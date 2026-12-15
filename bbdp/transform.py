"""Build SILVER and GOLD from plain SQL files, then publish GOLD blue/green.

Order of operations for one batch:
  1. SILVER: snowflake/transform/silver/*.sql (file name order)
  2. GOLD candidates into GOLD_STAGING: snowflake/transform/gold/*.sql
  3. Data quality checks (bbdp/dq/checks.yml) against SILVER and GOLD_STAGING
  4. Publish: zero-copy clone each candidate into GOLD, only if no ERROR check failed
  5. GOLD.DATA_FRESHNESS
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


def publish_gold(conn, batch_id: str) -> list[str]:
    """Promote GOLD_STAGING candidates to GOLD.  Each clone is atomic and zero-copy."""
    cur = conn.cursor()
    published = []
    for table in gold_tables():
        cur.execute(f"CREATE OR REPLACE TABLE GOLD.{table} CLONE GOLD_STAGING.{table}")
        published.append(table)
    freshness = (TRANSFORM_DIR / "publish_data_freshness.sql").read_text()
    for statement in split_statements(render(freshness, batch_id, "GOLD")):
        cur.execute(statement)
    return published
