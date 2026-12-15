"""Build SILVER and GOLD from plain SQL files, then publish GOLD as one atomic release.

Order of operations for one full build:
  1. SILVER: snowflake/transform/silver/*.sql (file name order)
  2. Start a candidate: drop GOLD_STAGING.RELEASE, so GOLD_STAGING no longer holds a
     complete release (a rollback can never publish a half-built candidate)
  3. GOLD candidates into GOLD_STAGING: snowflake/transform/gold/*.sql
  4. Data quality checks (bbdp/dq/checks.yml) against SILVER and GOLD_STAGING, then
     legacy report parity against GOLD_STAGING (bbdp/parity.py; run by bbdp.pipelines)
  5. Publish, only if every gate passed (publish_release):
       a. settle any earlier publication whose outcome was never recorded
       b. verify every table is present; write DATA_FRESHNESS (lineage per table and
          source) and RELEASE; record the release as PREPARED in OPS.RELEASE_HISTORY
       c. grant read access to the candidate, ALTER SCHEMA ... SWAP WITH GOLD (one atomic
          switch), and confirm which release GOLD actually serves
       d. whatever happened in (c), lock GOLD_STAGING (revoke read access) and verify the
          lock, then record the outcome: PUBLISHED (and the previous release SUPERSEDED)
          or FAILED
  6. The previous release is now in GOLD_STAGING; rollback_release swaps it back, but only
     if the history shows it is the release that was live immediately before

A roster refresh (bbdp.pipelines.step_refresh_current_rosters) clones the live release
into GOLD_STAGING, rebuilds the roster data, and publishes the same way.  Its lineage
rows say so: the cloned tables keep the source batch and dates they were built from.

Identifiers are kept separate, because they name different things:
  SOURCE_BATCH_ID           a source extraction or delivery (bbdp.release_inputs)
  TRANSFORMATION_RUN_ID     one execution of the build (OPS.PIPELINE_RUNS.RUN_ID)
  RELEASE_ID                one publication event; always new, never reused
  RESTORED_FROM_RELEASE_ID  for a restoration, the release whose recorded inputs it rebuilt
Restoring a past release therefore publishes a new release with the original source lineage.
"""

from __future__ import annotations

import logging
import re
from pathlib import Path

from bbdp.config import REPO_ROOT
from bbdp.connections import split_statements

log = logging.getLogger("bbdp")

TRANSFORM_DIR = REPO_ROOT / "snowflake" / "transform"
BATCH_RE = re.compile(r"^\d{8}T\d{6}$")
CREATED_TABLE_RE = re.compile(r"CREATE\s+OR\s+REPLACE\s+TABLE\s+\{\{gold\}\}\.(\w+)", re.IGNORECASE)


DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
PLACEHOLDER_RE = re.compile(r"\{\{(\w+)\}\}")


def render(sql: str, batch_id: str, gold_schema: str, variables: dict[str, str] | None = None) -> str:
    """Fill {{batch_id}}, {{gold}} and any named input ({{vendor_feed_date}}, {{vendor_batch_id}})."""
    values = {"batch_id": batch_id, **(variables or {}), "gold": gold_schema}
    for key, value in values.items():
        if key == "gold":
            continue
        if not (BATCH_RE.match(value) or DATE_RE.match(value)):
            raise ValueError(f"Invalid value for {{{{{key}}}}}: {value!r}")

    def fill(m: re.Match) -> str:
        if m.group(1) not in values:
            raise ValueError(f"No value for {{{{{m.group(1)}}}}}")
        return values[m.group(1)]

    return PLACEHOLDER_RE.sub(fill, sql)


def sql_files(layer: str) -> list[Path]:
    return sorted((TRANSFORM_DIR / layer).glob("*.sql"))


def gold_tables() -> list[str]:
    """Names of the GOLD tables built by the gold SQL files, in build order."""
    names: list[str] = []
    for path in sql_files("gold"):
        names.extend(m.group(1).upper() for m in CREATED_TABLE_RE.finditer(path.read_text()))
    return names


def run_layer(
    conn, layer: str, batch_id: str, gold_schema: str = "GOLD_STAGING", variables: dict[str, str] | None = None
) -> int:
    """Run a layer's SQL files.  Silver first applies the record policy (bbdp/record_policy.py)."""
    from bbdp import record_policy

    cur = conn.cursor()
    sql = [*record_policy.statements()] if layer == "silver" else []
    for path in sql_files(layer):
        sql.extend(split_statements(path.read_text()))
    for statement in sql:
        cur.execute(render(statement, batch_id, gold_schema, variables))
    return len(sql)


CANDIDATE = "GOLD_STAGING"
PUBLISHED = "GOLD"
RELEASE_TABLES = ("DATA_FRESHNESS", "RELEASE_INPUTS", "RELEASE")
HISTORY = "OPS.RELEASE_HISTORY"
APP_READER = "BASEBALL_APP_READER"  # BASEBALL_ANALYST inherits this role
SCOUTING_READER = "BASEBALL_SCOUTING_READER"  # granted per user or service; not inherited by analysts
READER_ROLES = (APP_READER, SCOUTING_READER)
SCOUTING_TABLES = frozenset({"SCOUTING_LATEST"})  # readable by SCOUTING_READER only


def reader_for(table: str) -> str:
    """The one role allowed to read a published GOLD table."""
    return SCOUTING_READER if table in SCOUTING_TABLES else APP_READER


# ---------------------------------------------------------------- lineage
LEGACY_DB = "LEGACY_DB"  # SQL Server extract, one batch per full build
VENDOR_REGISTER = "VENDOR_REGISTER"  # Chadwick identifier register, daily vendor file
MLB_ROSTERS = "MLB_ROSTERS"  # MLB Stats API roster payloads, one snapshot per club and roster type
CLUB_REFERENCE = "CLUB_REFERENCE"  # franchise to MLB team mapping, versioned with the code
SOURCES = (LEGACY_DB, VENDOR_REGISTER, MLB_ROSTERS, CLUB_REFERENCE)

# Direct sources: what each GOLD table's own SQL reads from SILVER or BRONZE.
TABLE_SOURCES: dict[str, tuple[str, ...]] = {
    "TEAM_SEASON_SUMMARY": (LEGACY_DB, CLUB_REFERENCE),
    "FRANCHISES": (LEGACY_DB, CLUB_REFERENCE),
    "PLAYER_SEASON_BATTING": (LEGACY_DB,),
    "PLAYER_SEASON_PITCHING": (LEGACY_DB,),
    "PLAYER_CAREER_BATTING": (),
    "PLAYER_CAREER_PITCHING": (),
    "TEAM_ROSTERS": (LEGACY_DB,),
    "DIM_PLAYER": (LEGACY_DB, VENDOR_REGISTER, MLB_ROSTERS),  # current-team columns come from rosters
    "TEAM_SEASON_HR_LEADERS": (LEGACY_DB,),
    "SCOUTING_LATEST": (LEGACY_DB,),
    "PLAYER_ID_EXCEPTIONS": (LEGACY_DB, VENDOR_REGISTER),
    "CURRENT_ROSTERS": (MLB_ROSTERS,),
    "PLAYER_BATTING_CHANGES": (),
    "PLAYER_PITCHING_CHANGES": (),
}

# Upstream dependencies: the GOLD tables of the same release each table's SQL reads.  The
# sources of an upstream table reach this one indirectly; DATA_FRESHNESS lists them as
# UPSTREAM lineage, naming the tables they arrive through.  Checked against the SQL by a test.
TABLE_DEPENDENCIES: dict[str, tuple[str, ...]] = {
    "TEAM_SEASON_SUMMARY": (),
    "FRANCHISES": (),
    "PLAYER_SEASON_BATTING": (),
    "PLAYER_SEASON_PITCHING": (),
    "PLAYER_CAREER_BATTING": ("PLAYER_SEASON_BATTING",),
    "PLAYER_CAREER_PITCHING": ("PLAYER_SEASON_PITCHING",),
    "TEAM_ROSTERS": (),
    "DIM_PLAYER": ("TEAM_ROSTERS",),
    "TEAM_SEASON_HR_LEADERS": (),
    "SCOUTING_LATEST": (),
    "PLAYER_ID_EXCEPTIONS": (),
    "CURRENT_ROSTERS": ("DIM_PLAYER", "FRANCHISES", "TEAM_SEASON_SUMMARY"),
    "PLAYER_BATTING_CHANGES": ("PLAYER_SEASON_BATTING",),
    "PLAYER_PITCHING_CHANGES": ("PLAYER_SEASON_PITCHING",),
}

FULL_BUILD = frozenset(SOURCES)
ROSTER_REFRESH = frozenset({MLB_ROSTERS})
ROSTER_TABLES = frozenset({"CURRENT_ROSTERS", "DIM_PLAYER"})  # rebuilt (DIM_PLAYER: current-team columns)


def all_sources(table: str) -> set[str]:
    """Direct and upstream sources of a table."""
    found = set(TABLE_SOURCES[table])
    for dep in TABLE_DEPENDENCIES[table]:
        found |= all_sources(dep)
    return found


def lineage_entries(table: str) -> list[tuple[str, str, str | None]]:
    """(source, DIRECT or UPSTREAM, via) for a table; via names the upstream tables a source arrives through."""
    out = [(s, "DIRECT", None) for s in TABLE_SOURCES[table]]
    upstream: dict[str, list[str]] = {}
    for dep in TABLE_DEPENDENCIES[table]:
        for source in sorted(all_sources(dep)):
            upstream.setdefault(source, []).append(f"GOLD.{dep}")
    out += [(s, "UPSTREAM", ", ".join(via)) for s, via in sorted(upstream.items()) if s not in TABLE_SOURCES[table]]
    return out


FRESHNESS_COLUMNS = (
    "TABLE_NAME",
    "SOURCE",
    "LINEAGE",
    "VIA",
    "SOURCE_BATCH_ID",
    "SOURCE_BATCH_IDS",
    "SOURCE_EFFECTIVE_DATE_MIN",
    "SOURCE_EFFECTIVE_DATE",
    "SOURCE_EXTRACTED_AT",
    "EXPECTED_INPUTS",
    "RECEIVED_INPUTS",
    "OUTSTANDING_INPUTS",
    "COMPLETION_STATUS",
    "TRANSFORMED_AT",
    "ROW_COUNT",
    "RELEASE_ID",
)
FRESHNESS_DDL = """CREATE OR REPLACE TABLE {schema}.DATA_FRESHNESS (
    TABLE_NAME                VARCHAR(200)  NOT NULL,  -- GOLD.<table>
    SOURCE                    VARCHAR(40)   NOT NULL,  -- LEGACY_DB, VENDOR_REGISTER, MLB_ROSTERS, CLUB_REFERENCE
    LINEAGE                   VARCHAR(10)   NOT NULL,  -- DIRECT, or UPSTREAM through another GOLD table
    VIA                       VARCHAR(500),            -- the upstream GOLD tables (UPSTREAM only)
    SOURCE_BATCH_ID           VARCHAR(40),             -- the most recent contributing batch
    SOURCE_BATCH_IDS          VARCHAR(4000),           -- every contributing batch
    SOURCE_EFFECTIVE_DATE_MIN DATE,                    -- oldest date the inputs describe
    SOURCE_EFFECTIVE_DATE     DATE,                    -- newest date the inputs describe
    SOURCE_EXTRACTED_AT       TIMESTAMP_NTZ,           -- when the newest input was extracted or received
    EXPECTED_INPUTS           NUMBER(38,0),            -- e.g. 30 club rosters
    RECEIVED_INPUTS           NUMBER(38,0),
    OUTSTANDING_INPUTS        NUMBER(38,0),            -- expected but not received
    COMPLETION_STATUS         VARCHAR(10),             -- COMPLETE or PARTIAL
    TRANSFORMED_AT            TIMESTAMP_NTZ,           -- when this table was last built
    ROW_COUNT                 NUMBER(38,0),
    RELEASE_ID                VARCHAR(20)   NOT NULL   -- publishing release; PUBLISHED_AT is in OPS.RELEASE_HISTORY
)"""


def summarize_inputs(inputs, source: str) -> tuple:
    """Lineage values for one source from a release's inputs (see FRESHNESS_DDL, columns 5 to 13)."""
    rows = [i for i in inputs if i.source == source]
    received = [i for i in rows if i.status == "RECEIVED"]
    expected = [i for i in rows if i.expected]
    outstanding = [i for i in expected if i.status != "RECEIVED"]
    dates = sorted(i.effective_date for i in received if i.effective_date is not None)
    loaded = [i for i in received if i.loaded_at is not None]
    latest = max(loaded, key=lambda i: i.loaded_at) if loaded else (received[0] if received else None)
    batches = sorted({i.batch_id for i in received if i.batch_id})
    return (
        latest.batch_id if latest else None,
        ",".join(batches)[:4000] or None,
        dates[0] if dates else None,
        dates[-1] if dates else None,
        latest.loaded_at if latest else None,
        len(expected),
        len([i for i in expected if i.status == "RECEIVED"]),
        len(outstanding),
        "PARTIAL" if outstanding or not received else "COMPLETE",
    )


# ---------------------------------------------------------------- release mechanics
class ReleaseError(RuntimeError):
    """A release could not be published or rolled back."""


def _table_stats(cur, schema: str) -> dict[str, tuple[int | None, object]]:
    """table -> (row count, last altered) for the base tables in a GOLD schema."""
    cur.execute(
        "SELECT TABLE_NAME, ROW_COUNT, LAST_ALTERED FROM INFORMATION_SCHEMA.TABLES "
        "WHERE TABLE_SCHEMA = %s AND TABLE_TYPE = 'BASE TABLE'",
        (schema,),
    )
    return {r[0]: (r[1], r[2]) for r in cur.fetchall()}


def _tables_in(cur, schema: str) -> set[str]:
    return set(_table_stats(cur, schema))


def _release_id(cur, schema: str) -> str | None:
    if "RELEASE" not in _tables_in(cur, schema):
        return None
    cur.execute(f"SELECT RELEASE_ID FROM {schema}.RELEASE")
    row = cur.fetchone()
    return row[0] if row else None


def begin_candidate(conn) -> None:
    """Mark GOLD_STAGING as an incomplete candidate before any table in it is rebuilt."""
    conn.cursor().execute(f"DROP TABLE IF EXISTS {CANDIDATE}.RELEASE")


def candidate_from_published(conn) -> None:
    """Start a candidate as a zero-copy clone of the published release (for partial refreshes).

    DATA_FRESHNESS and RELEASE_INPUTS are cloned too, so the tables that are not rebuilt keep
    their lineage and the release records the inputs they were built from.
    """
    cur = conn.cursor()
    published = _tables_in(cur, PUBLISHED)
    carried = ["DATA_FRESHNESS", "RELEASE_INPUTS"]
    missing = sorted((set(gold_tables()) | set(carried)) - published)
    if missing:
        raise ReleaseError(f"GOLD has no complete release to refresh from (missing {missing}); run a full build")
    begin_candidate(conn)
    for table in [*gold_tables(), *carried]:
        cur.execute(f"CREATE OR REPLACE TABLE {CANDIDATE}.{table} CLONE {PUBLISHED}.{table}")


# ---------------------------------------------------------------- release history
def _history(cur, release_id: str | None) -> dict | None:
    if release_id is None:
        return None
    cur.execute(
        f"SELECT RELEASE_ID, PREVIOUS_RELEASE_ID, STATUS, PUBLISHED_AT FROM {HISTORY} WHERE RELEASE_ID = %s",
        (release_id,),
    )
    row = cur.fetchone()
    if not row:
        return None
    return {"release_id": row[0], "previous_release_id": row[1], "status": row[2], "published_at": row[3]}


def require_published(conn, release_id: str) -> dict:
    """The history entry of a release that was published successfully at some point."""
    entry = _history(conn.cursor(), release_id)
    if not entry or entry["published_at"] is None:
        status = entry["status"] if entry else "not recorded"
        raise ReleaseError(f"Release {release_id} was never published successfully (status {status})")
    return entry


def _set_status(cur, release_id: str, status: str, detail: str, *, published: bool = False) -> None:
    published_at = ", PUBLISHED_AT = COALESCE(PUBLISHED_AT, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ)" if published else ""
    cur.execute(
        f"UPDATE {HISTORY} SET STATUS = %s, DETAIL = %s, UPDATED_AT = CURRENT_TIMESTAMP()::TIMESTAMP_NTZ"
        f"{published_at} WHERE RELEASE_ID = %s",
        (status, detail[:4000], release_id),
    )


def _record_prepared(
    cur,
    release_id: str,
    previous: str | None,
    kind: str,
    batch: str | None,
    validation: str,
    run_id: str | None,
    restored_from: str | None,
) -> None:
    if _history(cur, release_id):
        raise ReleaseError(f"Release id {release_id} has already been used; every publication needs a new release id")
    cur.execute(
        f"INSERT INTO {HISTORY} (RELEASE_ID, PREVIOUS_RELEASE_ID, KIND, STATUS, SOURCE_BATCH_ID, VALIDATION_STATUS, "
        "TRANSFORMATION_RUN_ID, RESTORED_FROM_RELEASE_ID, PREPARED_AT, UPDATED_AT) "
        "SELECT %s, %s, %s, 'PREPARED', %s, %s, %s, %s, "
        "CURRENT_TIMESTAMP()::TIMESTAMP_NTZ, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ",
        (release_id, previous, kind, batch, validation[:400], run_id, restored_from),
    )


def _lock_staging(cur) -> None:
    """Make GOLD_STAGING unreadable to consumers, then verify that it is."""
    for role in READER_ROLES:
        cur.execute(f"REVOKE SELECT ON ALL TABLES IN SCHEMA {CANDIDATE} FROM ROLE {role}")
    still_readable = []
    for table in sorted(_tables_in(cur, CANDIDATE)):
        cur.execute(f"SHOW GRANTS ON TABLE {CANDIDATE}.{table}")
        # SHOW GRANTS columns: created_on, privilege, granted_on, name, granted_to, grantee_name, ...
        for row in cur.fetchall():
            if row[1] == "SELECT" and row[5] in READER_ROLES:
                still_readable.append(f"{table} ({row[5]})")
    if still_readable:
        raise ReleaseError(f"{CANDIDATE} is still readable after the revoke: {', '.join(still_readable)}")


def reconcile_release_state(conn) -> dict:
    """Confirm which release GOLD serves, lock GOLD_STAGING, and settle unrecorded outcomes.

    Run before every publish and rollback, and on demand (``python -m bbdp.pipelines
    release-status``) after a failure whose outcome is unclear, such as a lost connection
    during the swap.  A release left PREPARED is PUBLISHED if GOLD serves it, else FAILED.
    """
    cur = conn.cursor()
    live = _release_id(cur, PUBLISHED)
    staged = _release_id(cur, CANDIDATE)
    _lock_staging(cur)
    cur.execute(f"SELECT RELEASE_ID FROM {HISTORY} WHERE STATUS = 'PREPARED'")
    for (pending,) in cur.fetchall():
        if pending == live:
            _settle_published(cur, pending, "Outcome confirmed afterwards: GOLD serves this release")
        else:
            _set_status(cur, pending, "FAILED", f"Not published; GOLD serves {live!r} (confirmed afterwards)")
    if live is not None and _history(cur, live) is None:
        # Published before release history existed: recorded, but it has no known predecessor.
        cur.execute(
            f"INSERT INTO {HISTORY} (RELEASE_ID, KIND, STATUS, PREPARED_AT, UPDATED_AT, DETAIL) "
            "SELECT %s, 'UNKNOWN', 'PUBLISHED', CURRENT_TIMESTAMP()::TIMESTAMP_NTZ, "
            "CURRENT_TIMESTAMP()::TIMESTAMP_NTZ, 'Found live in GOLD; published before release history was kept'",
            (live,),
        )
    return {"live": live, "staged": staged, "staged_status": (_history(cur, staged) or {}).get("status")}


def _settle_published(cur, release_id: str, detail: str) -> None:
    entry = _history(cur, release_id)
    previous = entry and entry["previous_release_id"]
    if previous:
        _set_status(cur, previous, "SUPERSEDED", f"Replaced by {release_id}")
    _set_status(cur, release_id, "PUBLISHED", detail, published=True)


def _swap(cur, expected_release: str) -> str | None:
    """Grant the candidate, swap it in, and lock whatever GOLD_STAGING holds afterwards.

    Returns the release GOLD serves after the attempt.  If the swap raised, the outcome is
    established from GOLD.RELEASE rather than assumed, and GOLD_STAGING is locked either way:
    before a failed swap it holds the granted candidate, after a swap the replaced release.
    """
    try:
        # Each table is granted to exactly one reader role: scouting tables to the scouting
        # role, everything else to the general application role.
        for role in READER_ROLES:
            cur.execute(f"GRANT USAGE ON SCHEMA {CANDIDATE} TO ROLE {role}")
        for table in sorted(_tables_in(cur, CANDIDATE)):
            cur.execute(f"GRANT SELECT ON TABLE {CANDIDATE}.{table} TO ROLE {reader_for(table)}")
        cur.execute(f"ALTER SCHEMA {CANDIDATE} SWAP WITH {PUBLISHED}")
    except Exception as exc:
        try:
            live = _release_id(cur, PUBLISHED)
            _lock_staging(cur)
        except Exception as cleanup_exc:
            raise ReleaseError(
                f"Publishing {expected_release} failed ({exc}) and the outcome could not be confirmed "
                f"({cleanup_exc}).  Run `python -m bbdp.pipelines release-status` before anything else."
            ) from exc
        if live != expected_release:
            raise
        log.warning("Swap reported an error (%s) but GOLD serves %s; treating it as published", exc, live)
        return live
    live = _release_id(cur, PUBLISHED)
    _lock_staging(cur)
    return live


def publish_release(
    conn,
    release_id: str,
    *,
    kind: str = "FULL",
    rebuilt_sources: frozenset[str] = FULL_BUILD,
    rebuilt_tables: frozenset[str] | None = None,
    transformation_run_id: str | None = None,
    restored_from: str | None = None,
    validation: str = "Data quality and report parity passed",
) -> list[str]:
    """Publish the candidate in GOLD_STAGING as the new GOLD release, atomically.

    release_id: a new id for this publication; ids are never reused (a restoration of a
    past release is a new publication that records RESTORED_FROM_RELEASE_ID).
    rebuilt_sources / rebuilt_tables: what this release built afresh.  Source lineage always
    comes from the candidate's RELEASE_INPUTS; the build time of tables not rebuilt is carried
    over from the candidate's DATA_FRESHNESS (cloned from the live release).
    """
    from bbdp import release_inputs

    if not BATCH_RE.match(release_id):
        raise ValueError(f"Invalid release id {release_id!r}")
    rebuilt_tables = frozenset(TABLE_SOURCES) if rebuilt_tables is None else rebuilt_tables
    cur = conn.cursor()
    reconcile_release_state(conn)
    if _history(cur, release_id):
        raise ReleaseError(f"Release id {release_id} has already been used; every publication needs a new release id")
    expected = gold_tables()
    if set(expected) != set(TABLE_SOURCES) or set(expected) != set(TABLE_DEPENDENCIES):
        differing = sorted((set(expected) ^ set(TABLE_SOURCES)) | (set(expected) ^ set(TABLE_DEPENDENCIES)))
        raise ReleaseError(f"The lineage catalog does not match the gold SQL files: {differing}")
    stats = _table_stats(cur, CANDIDATE)
    missing = sorted((set(expected) | {"RELEASE_INPUTS"}) - set(stats))
    if missing:
        raise ReleaseError(f"Candidate is incomplete; GOLD not published.  Missing: {missing}")
    for extra in sorted(set(stats) - set(expected) - set(RELEASE_TABLES)):
        cur.execute(f"DROP TABLE {CANDIDATE}.{extra}")  # a table no longer built must not be republished
    inputs = release_inputs.read_candidate(cur)

    previous = _release_id(cur, PUBLISHED)
    _write_freshness(cur, release_id, stats, inputs, rebuilt_sources, rebuilt_tables)
    primary = LEGACY_DB if LEGACY_DB in rebuilt_sources else sorted(rebuilt_sources)[0]
    cur.execute(
        f"CREATE OR REPLACE TABLE {CANDIDATE}.RELEASE AS SELECT %s AS RELEASE_ID, %s AS KIND, "
        "%s AS PREVIOUS_RELEASE_ID, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ AS PREPARED_AT, "
        f"COUNT(DISTINCT TABLE_NAME) AS TABLE_COUNT FROM {CANDIDATE}.DATA_FRESHNESS",
        (release_id, kind, previous),
    )
    if _release_id(cur, CANDIDATE) != release_id:
        raise ReleaseError("Candidate release record was not written; GOLD not published")
    _record_prepared(
        cur,
        release_id,
        previous,
        kind,
        summarize_inputs(inputs, primary)[0],
        validation,
        transformation_run_id,
        restored_from,
    )
    release_inputs.persist(cur, release_id, inputs)

    try:
        live = _swap(cur, release_id)
    except Exception as exc:
        if _live_or_none(cur) == release_id:  # the swap took effect; something after it failed
            _settle_published(cur, release_id, f"Published, but a follow-up step failed: {exc}")
        else:
            _set_status(cur, release_id, "FAILED", f"Not published ({exc}); GOLD still serves {previous!r}")
        raise
    if live != release_id:
        _set_status(cur, release_id, "FAILED", f"After the swap GOLD serves {live!r}")
        raise ReleaseError(f"After the swap GOLD.RELEASE is {live!r}, expected {release_id!r}")
    _settle_published(cur, release_id, f"Published; replaced {previous!r}")
    return expected


def _live_or_none(cur) -> str | None:
    try:
        return _release_id(cur, PUBLISHED)
    except Exception:  # the outcome stays PREPARED; reconcile_release_state settles it later
        return None


def _write_freshness(cur, release_id, stats, inputs, rebuilt_sources, rebuilt_tables) -> None:
    """One row per table and source (direct or upstream), from the release's recorded inputs."""
    carried: dict[tuple[str, str], object] = {}
    if rebuilt_tables != frozenset(TABLE_SOURCES):
        cur.execute(f"SELECT TABLE_NAME, SOURCE, TRANSFORMED_AT FROM {CANDIDATE}.DATA_FRESHNESS")
        carried = {(r[0], r[1]): r[2] for r in cur.fetchall()}
    summaries = {s: summarize_inputs(inputs, s) for s in SOURCES}
    rows = []
    for table in TABLE_SOURCES:
        row_count, last_altered = stats[table]
        for source, lineage, via in lineage_entries(table):
            if not any(i.source == source for i in inputs):
                raise ReleaseError(f"No recorded input for {source}, which GOLD.{table} depends on")
            rebuilt_now = table in rebuilt_tables and (lineage == "UPSTREAM" or source in rebuilt_sources)
            if rebuilt_now:
                transformed = last_altered
            elif (f"GOLD.{table}", source) in carried:
                transformed = carried[(f"GOLD.{table}", source)]
            else:
                raise ReleaseError(f"No build time for GOLD.{table} from {source}: neither rebuilt nor carried over")
            rows.append((f"GOLD.{table}", source, lineage, via, *summaries[source], transformed, row_count, release_id))
    cur.execute(FRESHNESS_DDL.format(schema=CANDIDATE))
    cur.executemany(
        f"INSERT INTO {CANDIDATE}.DATA_FRESHNESS ({', '.join(FRESHNESS_COLUMNS)}) "
        f"VALUES ({', '.join(['%s'] * len(FRESHNESS_COLUMNS))})",
        rows,
    )


def rollback_release(conn) -> str:
    """Swap the previous release (kept in GOLD_STAGING) back into GOLD.

    Allowed only when the release history shows that GOLD_STAGING holds exactly the release
    that was live before the current one, and that it was published successfully.  A
    candidate whose publication failed, a release already rolled back, or a schema the next
    build has started to overwrite is never promoted.
    """
    cur = conn.cursor()
    state = reconcile_release_state(conn)
    live, target = state["live"], state["staged"]
    if target is None:
        raise ReleaseError(
            "GOLD_STAGING does not hold a complete previous release (a newer build has started, or nothing "
            "has been published twice); restore with Time Travel instead (see docs/runbook.md)"
        )
    current = _history(cur, live) or {}
    target_entry = _history(cur, target)
    if target != current.get("previous_release_id"):
        status = (target_entry or {}).get("status", "not recorded")
        raise ReleaseError(
            f"GOLD_STAGING holds release {target} (status {status}), which is not the release that preceded "
            f"the live release {live} ({current.get('previous_release_id')!r}); rollback refused"
        )
    if not target_entry or target_entry["published_at"] is None or target_entry["status"] != "SUPERSEDED":
        raise ReleaseError(f"Release {target} was never published successfully; rollback refused")
    if set(gold_tables()) - _tables_in(cur, CANDIDATE):
        raise ReleaseError("The previous release in GOLD_STAGING is incomplete; rollback refused")
    try:
        restored = _swap(cur, target)
    except Exception:
        if _live_or_none(cur) == target:
            _set_status(cur, live, "ROLLED_BACK", f"Rolled back; {target} restored (a follow-up step failed)")
            _set_status(cur, target, "PUBLISHED", f"Restored by rollback of {live}")
        raise
    if restored != target:
        raise ReleaseError(f"Rollback did not take effect: GOLD serves {restored!r}")
    _set_status(cur, live, "ROLLED_BACK", f"Rolled back; {target} restored")
    _set_status(cur, target, "PUBLISHED", f"Restored by rollback of {live}")
    return target
