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
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from bbdp.config import REPO_ROOT
from bbdp.connections import split_statements

log = logging.getLogger("bbdp")

TRANSFORM_DIR = REPO_ROOT / "snowflake" / "transform"
BATCH_RE = re.compile(r"^\d{8}T\d{6}$")
CREATED_TABLE_RE = re.compile(r"CREATE\s+OR\s+REPLACE\s+TABLE\s+\{\{gold\}\}\.(\w+)", re.IGNORECASE)


def render(sql: str, batch_id: str, gold_schema: str) -> str:
    if not BATCH_RE.match(batch_id):
        raise ValueError(f"Invalid batch id {batch_id!r}")
    return sql.replace("{{batch_id}}", batch_id).replace("{{gold}}", gold_schema)


def sql_files(layer: str) -> list[Path]:
    return sorted((TRANSFORM_DIR / layer).glob("*.sql"))


def gold_tables() -> list[str]:
    """Names of the GOLD tables built by the gold SQL files, in build order."""
    names: list[str] = []
    for path in sql_files("gold"):
        names.extend(m.group(1).upper() for m in CREATED_TABLE_RE.finditer(path.read_text()))
    return names


def run_layer(conn, layer: str, batch_id: str, gold_schema: str = "GOLD_STAGING") -> int:
    cur = conn.cursor()
    statements = 0
    for path in sql_files(layer):
        for statement in split_statements(render(path.read_text(), batch_id, gold_schema)):
            cur.execute(statement)
            statements += 1
    return statements


CANDIDATE = "GOLD_STAGING"
PUBLISHED = "GOLD"
RELEASE_TABLES = ("DATA_FRESHNESS", "RELEASE")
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
MLB_ROSTERS = "MLB_ROSTERS"  # MLB Stats API roster payloads
SOURCES = (LEGACY_DB, VENDOR_REGISTER, MLB_ROSTERS)

# The sources each GOLD table is built from.  DATA_FRESHNESS has one row per pair, so an
# analyst can see when each part of a table was refreshed, not only when it was republished.
TABLE_SOURCES: dict[str, tuple[str, ...]] = {
    "TEAM_SEASON_SUMMARY": (LEGACY_DB,),
    "FRANCHISES": (LEGACY_DB,),
    "PLAYER_SEASON_BATTING": (LEGACY_DB,),
    "PLAYER_SEASON_PITCHING": (LEGACY_DB,),
    "PLAYER_CAREER_BATTING": (LEGACY_DB,),
    "PLAYER_CAREER_PITCHING": (LEGACY_DB,),
    "TEAM_ROSTERS": (LEGACY_DB,),
    "DIM_PLAYER": (LEGACY_DB, VENDOR_REGISTER, MLB_ROSTERS),  # current-team columns come from rosters
    "TEAM_SEASON_HR_LEADERS": (LEGACY_DB,),
    "SCOUTING_LATEST": (LEGACY_DB,),
    "PLAYER_ID_EXCEPTIONS": (LEGACY_DB, VENDOR_REGISTER),
    "CURRENT_ROSTERS": (MLB_ROSTERS,),
}

FULL_BUILD = frozenset(SOURCES)
ROSTER_REFRESH = frozenset({MLB_ROSTERS})

FRESHNESS_COLUMNS = (
    "TABLE_NAME",
    "SOURCE",
    "SOURCE_BATCH_ID",
    "SOURCE_EFFECTIVE_DATE",
    "SOURCE_EXTRACTED_AT",
    "TRANSFORMED_AT",
    "ROW_COUNT",
    "RELEASE_ID",
)
FRESHNESS_DDL = """CREATE OR REPLACE TABLE {schema}.DATA_FRESHNESS (
    TABLE_NAME            VARCHAR(200)  NOT NULL,  -- GOLD.<table>
    SOURCE                VARCHAR(40)   NOT NULL,  -- LEGACY_DB, VENDOR_REGISTER, MLB_ROSTERS
    SOURCE_BATCH_ID       VARCHAR(20),             -- the load batch the data came from
    SOURCE_EFFECTIVE_DATE DATE,                    -- the date the source data describes
    SOURCE_EXTRACTED_AT   TIMESTAMP_NTZ,           -- when it was extracted or received
    TRANSFORMED_AT        TIMESTAMP_NTZ,           -- when this table was last built from it
    ROW_COUNT             NUMBER(38,0),
    RELEASE_ID            VARCHAR(20)   NOT NULL   -- publishing release; PUBLISHED_AT is in OPS.RELEASE_HISTORY
)"""


@dataclass(frozen=True)
class SourceLineage:
    batch_id: str | None
    effective_date: object  # date
    extracted_at: object  # datetime


def _legacy_lineage(batch_id: str) -> SourceLineage:
    """A legacy batch id is its extraction timestamp; the extract describes the database as of that day."""
    extracted = datetime.strptime(batch_id, "%Y%m%dT%H%M%S")
    return SourceLineage(batch_id, extracted.date(), extracted)


SOURCE_LINEAGE_SQL = {
    # The newest accepted register file, as SILVER.REGISTER reads it.
    VENDOR_REGISTER: (
        "SELECT MAX_BY(_BATCH_ID, _LOADED_AT), MAX(_FEED_DATE), MAX(_LOADED_AT) FROM BRONZE.CHADWICK_PEOPLE "
        "WHERE _FEED_DATE = (SELECT MAX(_FEED_DATE) FROM BRONZE.CHADWICK_PEOPLE)"
    ),
    # The newest roster payloads, as CURRENT_ROSTERS reads them.
    MLB_ROSTERS: "SELECT MAX_BY(_BATCH_ID, _LOADED_AT), MAX(ROSTER_DATE), MAX(_LOADED_AT) FROM BRONZE.MLB_ROSTER_RAW",
}


def _source_lineage(cur, source: str, legacy_batch_id: str | None) -> SourceLineage:
    if source == LEGACY_DB:
        if legacy_batch_id is None:
            raise ReleaseError("A release that rebuilds legacy data must name the legacy batch it was built from")
        return _legacy_lineage(legacy_batch_id)
    cur.execute(SOURCE_LINEAGE_SQL[source])
    row = cur.fetchone() or (None, None, None)
    return SourceLineage(*row)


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

    DATA_FRESHNESS is cloned too, so the tables that are not rebuilt keep their lineage.
    """
    cur = conn.cursor()
    published = _tables_in(cur, PUBLISHED)
    missing = sorted((set(gold_tables()) | {"DATA_FRESHNESS"}) - published)
    if missing:
        raise ReleaseError(f"GOLD has no complete release to refresh from (missing {missing}); run a full build")
    begin_candidate(conn)
    for table in [*gold_tables(), "DATA_FRESHNESS"]:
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


def _set_status(cur, release_id: str, status: str, detail: str, *, published: bool = False) -> None:
    published_at = ", PUBLISHED_AT = COALESCE(PUBLISHED_AT, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ)" if published else ""
    cur.execute(
        f"UPDATE {HISTORY} SET STATUS = %s, DETAIL = %s, UPDATED_AT = CURRENT_TIMESTAMP()::TIMESTAMP_NTZ"
        f"{published_at} WHERE RELEASE_ID = %s",
        (status, detail[:4000], release_id),
    )


def _record_prepared(cur, release_id: str, previous: str | None, kind: str, batch: str | None, validation: str):
    cur.execute(f"DELETE FROM {HISTORY} WHERE RELEASE_ID = %s AND STATUS IN ('PREPARED', 'FAILED')", (release_id,))
    if _history(cur, release_id):
        raise ReleaseError(f"Release {release_id} was already published; use a new release id")
    cur.execute(
        f"INSERT INTO {HISTORY} (RELEASE_ID, PREVIOUS_RELEASE_ID, KIND, STATUS, SOURCE_BATCH_ID, VALIDATION_STATUS, "
        "PREPARED_AT, UPDATED_AT) SELECT %s, %s, %s, 'PREPARED', %s, %s, "
        "CURRENT_TIMESTAMP()::TIMESTAMP_NTZ, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ",
        (release_id, previous, kind, batch, validation[:400]),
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
    legacy_batch_id: str | None = None,
    validation: str = "Data quality and report parity passed",
) -> list[str]:
    """Publish the candidate in GOLD_STAGING as the new GOLD release, atomically.

    rebuilt_sources: the sources this release read afresh.  Lineage for the others is
    carried over from the candidate's DATA_FRESHNESS (cloned from the live release).
    """
    if not BATCH_RE.match(release_id):
        raise ValueError(f"Invalid release id {release_id!r}")
    cur = conn.cursor()
    reconcile_release_state(conn)
    expected = gold_tables()
    if set(expected) != set(TABLE_SOURCES):
        differing = sorted(set(expected) ^ set(TABLE_SOURCES))
        raise ReleaseError(f"TABLE_SOURCES does not match the gold SQL files: {differing}")
    stats = _table_stats(cur, CANDIDATE)
    missing = sorted(set(expected) - set(stats))
    if missing:
        raise ReleaseError(f"Candidate is incomplete; GOLD not published.  Missing: {missing}")
    for extra in sorted(set(stats) - set(expected) - set(RELEASE_TABLES)):
        cur.execute(f"DROP TABLE {CANDIDATE}.{extra}")  # a table no longer built must not be republished

    previous = _release_id(cur, PUBLISHED)
    legacy_batch_id = legacy_batch_id or (release_id if LEGACY_DB in rebuilt_sources else None)
    lineage = _write_freshness(cur, release_id, stats, rebuilt_sources, legacy_batch_id)
    primary = LEGACY_DB if LEGACY_DB in lineage else sorted(lineage)[0]
    cur.execute(
        f"CREATE OR REPLACE TABLE {CANDIDATE}.RELEASE AS SELECT %s AS RELEASE_ID, %s AS KIND, "
        "%s AS PREVIOUS_RELEASE_ID, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ AS PREPARED_AT, "
        f"COUNT(DISTINCT TABLE_NAME) AS TABLE_COUNT FROM {CANDIDATE}.DATA_FRESHNESS",
        (release_id, kind, previous),
    )
    if _release_id(cur, CANDIDATE) != release_id:
        raise ReleaseError("Candidate release record was not written; GOLD not published")
    _record_prepared(cur, release_id, previous, kind, lineage[primary].batch_id, validation)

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


def _write_freshness(cur, release_id, stats, rebuilt_sources, legacy_batch_id) -> dict[str, SourceLineage]:
    carried: dict[tuple[str, str], tuple] = {}
    if rebuilt_sources != FULL_BUILD:
        cur.execute(
            "SELECT TABLE_NAME, SOURCE, SOURCE_BATCH_ID, SOURCE_EFFECTIVE_DATE, SOURCE_EXTRACTED_AT, TRANSFORMED_AT "
            f"FROM {CANDIDATE}.DATA_FRESHNESS"
        )
        carried = {(r[0], r[1]): r[2:] for r in cur.fetchall()}
    lineage = {s: _source_lineage(cur, s, legacy_batch_id) for s in sorted(rebuilt_sources)}
    rows = []
    for table, sources in TABLE_SOURCES.items():
        row_count, last_altered = stats[table]
        for source in sources:
            if source in lineage:
                lin = lineage[source]
                values = (lin.batch_id, lin.effective_date, lin.extracted_at, last_altered)
            elif (f"GOLD.{table}", source) in carried:
                values = carried[(f"GOLD.{table}", source)]
            else:
                raise ReleaseError(f"No lineage for GOLD.{table} from {source}: neither rebuilt nor carried over")
            rows.append((f"GOLD.{table}", source, *values, row_count, release_id))
    cur.execute(FRESHNESS_DDL.format(schema=CANDIDATE))
    cur.executemany(
        f"INSERT INTO {CANDIDATE}.DATA_FRESHNESS ({', '.join(FRESHNESS_COLUMNS)}) "
        f"VALUES ({', '.join(['%s'] * len(FRESHNESS_COLUMNS))})",
        rows,
    )
    return lineage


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
