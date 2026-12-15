"""Build SILVER and GOLD from plain SQL files, then publish GOLD as one atomic release.

Order of operations for one batch:
  1. SILVER: snowflake/transform/silver/*.sql (file name order)
  2. Start a candidate: drop GOLD_STAGING.RELEASE, so GOLD_STAGING no longer holds a
     complete release (a rollback can never publish a half-built candidate)
  3. GOLD candidates into GOLD_STAGING: snowflake/transform/gold/*.sql
  4. Data quality checks (bbdp/dq/checks.yml) against SILVER and GOLD_STAGING, then
     legacy report parity against GOLD_STAGING (bbdp/parity.py; run by bbdp.pipelines)
  5. Publish, only if every gate passed: verify every table is present, write
     DATA_FRESHNESS and RELEASE, grant read access, then ALTER SCHEMA ... SWAP WITH GOLD
     (one atomic switch), and verify GOLD.RELEASE names the new release
  6. The previous release is now in GOLD_STAGING; rollback_release swaps it back
"""

from __future__ import annotations

import re
from pathlib import Path

from bbdp.config import REPO_ROOT
from bbdp.connections import split_statements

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
APP_READER = "BASEBALL_APP_READER"  # BASEBALL_ANALYST inherits this role
SCOUTING_READER = "BASEBALL_SCOUTING_READER"  # granted per user or service; not inherited by analysts
READER_ROLES = (APP_READER, SCOUTING_READER)
SCOUTING_TABLES = frozenset({"SCOUTING_LATEST"})  # readable by SCOUTING_READER only


def reader_for(table: str) -> str:
    """The one role allowed to read a published GOLD table."""
    return SCOUTING_READER if table in SCOUTING_TABLES else APP_READER


class ReleaseError(RuntimeError):
    """A release could not be published or rolled back; GOLD was left as it was."""


def _tables_in(cur, schema: str) -> set[str]:
    cur.execute(
        "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = %s AND TABLE_TYPE = 'BASE TABLE'",
        (schema,),
    )
    return {r[0] for r in cur.fetchall()}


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
    """Start a candidate as a zero-copy clone of the published release (for partial refreshes)."""
    cur = conn.cursor()
    published = _tables_in(cur, PUBLISHED)
    missing = sorted(set(gold_tables()) - published)
    if missing:
        raise ReleaseError(f"GOLD has no complete release to refresh from (missing {missing}); run a full build")
    begin_candidate(conn)
    for table in gold_tables():
        cur.execute(f"CREATE OR REPLACE TABLE {CANDIDATE}.{table} CLONE {PUBLISHED}.{table}")


def _swap_and_verify(cur, expected_release: str) -> None:
    # Each table is granted to exactly one reader role: scouting tables to the scouting
    # role, everything else to the general application role.
    for role in READER_ROLES:
        cur.execute(f"GRANT USAGE ON SCHEMA {CANDIDATE} TO ROLE {role}")
    for table in sorted(_tables_in(cur, CANDIDATE)):
        cur.execute(f"GRANT SELECT ON TABLE {CANDIDATE}.{table} TO ROLE {reader_for(table)}")
    cur.execute(f"ALTER SCHEMA {CANDIDATE} SWAP WITH {PUBLISHED}")
    live = _release_id(cur, PUBLISHED)
    if live != expected_release:
        raise ReleaseError(f"After the swap GOLD.RELEASE is {live!r}, expected {expected_release!r}")
    # The schema now named GOLD_STAGING holds the release that was just replaced.  It is
    # kept for rollback but is not readable until it is published again.
    for role in READER_ROLES:
        cur.execute(f"REVOKE SELECT ON ALL TABLES IN SCHEMA {CANDIDATE} FROM ROLE {role}")


def publish_release(conn, release_id: str) -> list[str]:
    """Publish the candidate in GOLD_STAGING as the new GOLD release, atomically."""
    if not BATCH_RE.match(release_id):
        raise ValueError(f"Invalid release id {release_id!r}")
    cur = conn.cursor()
    expected = gold_tables()
    present = _tables_in(cur, CANDIDATE)
    missing = sorted(set(expected) - present)
    if missing:
        raise ReleaseError(f"Candidate is incomplete; GOLD not published.  Missing: {missing}")
    for extra in sorted(present - set(expected) - set(RELEASE_TABLES)):
        cur.execute(f"DROP TABLE {CANDIDATE}.{extra}")  # a table no longer built must not be republished
    for statement in split_statements(render((TRANSFORM_DIR / "release.sql").read_text(), release_id, CANDIDATE)):
        cur.execute(statement)
    if _release_id(cur, CANDIDATE) != release_id:
        raise ReleaseError("Candidate release record was not written; GOLD not published")
    _swap_and_verify(cur, release_id)
    return expected


def rollback_release(conn) -> str:
    """Swap the previous release (kept in GOLD_STAGING) back into GOLD.

    Only possible until the next build starts: begin_candidate removes GOLD_STAGING.RELEASE,
    after which GOLD_STAGING no longer holds a complete release and rollback is refused.
    """
    cur = conn.cursor()
    previous = _release_id(cur, CANDIDATE)
    if previous is None:
        raise ReleaseError(
            "GOLD_STAGING does not hold a complete previous release (a newer build has started, or nothing "
            "has been published twice); restore with Time Travel instead (see docs/runbook.md)"
        )
    if set(gold_tables()) - _tables_in(cur, CANDIDATE):
        raise ReleaseError("The previous release in GOLD_STAGING is incomplete; rollback refused")
    _swap_and_verify(cur, previous)
    return previous
