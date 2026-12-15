"""Apply Snowflake infrastructure as code.

    python -m bbdp.migrate account      # roles, warehouses, resource monitor, database (ACCOUNTADMIN)
    python -m bbdp.migrate up           # versioned migrations V###__*.sql, in order, once each
    python -m bbdp.migrate status       # show applied and pending migrations
    python -m bbdp.migrate up --dry-run # print what would run

Versioned migrations are recorded in OPS.SCHEMA_HISTORY with a SHA-256 checksum.
Editing a migration after it has been applied is refused: add a new one instead.
"""

from __future__ import annotations

import argparse
import hashlib
import re
import sys
import time
from dataclasses import dataclass
from pathlib import Path

from bbdp.config import REPO_ROOT, get_settings
from bbdp.connections import snowflake, split_statements

MIGRATIONS_DIR = REPO_ROOT / "snowflake" / "migrations"
ACCOUNT_DIR = REPO_ROOT / "snowflake" / "account"
VERSION_RE = re.compile(r"^V(\d{3})__([a-z0-9_]+)\.sql$")

BOOTSTRAP = [
    "CREATE SCHEMA IF NOT EXISTS OPS WITH MANAGED ACCESS",
    """CREATE TABLE IF NOT EXISTS OPS.SCHEMA_HISTORY (
         VERSION      VARCHAR(10)   NOT NULL,
         DESCRIPTION  VARCHAR(200)  NOT NULL,
         SCRIPT       VARCHAR(300)  NOT NULL,
         CHECKSUM     VARCHAR(64)   NOT NULL,
         APPLIED_BY   VARCHAR(100)  NOT NULL,
         APPLIED_AT   TIMESTAMP_NTZ NOT NULL,
         EXECUTION_MS NUMBER(38,0)  NOT NULL,
         CONSTRAINT PK_SCHEMA_HISTORY PRIMARY KEY (VERSION))""",
]


@dataclass(frozen=True)
class Migration:
    version: str
    description: str
    path: Path

    @property
    def checksum(self) -> str:
        return hashlib.sha256(self.path.read_bytes()).hexdigest()


def discover(directory: Path = MIGRATIONS_DIR) -> list[Migration]:
    migrations = []
    for path in sorted(directory.glob("*.sql")):
        match = VERSION_RE.match(path.name)
        if not match:
            raise ValueError(f"Migration file name must look like V001__some_change.sql: {path.name}")
        migrations.append(Migration(match.group(1), match.group(2).replace("_", " "), path))
    versions = [m.version for m in migrations]
    if len(versions) != len(set(versions)):
        raise ValueError(f"Duplicate migration versions: {versions}")
    return migrations


def plan(migrations: list[Migration], applied: dict[str, str]) -> list[Migration]:
    """Return pending migrations; refuse if an applied migration was edited."""
    for m in migrations:
        if m.version in applied and applied[m.version] != m.checksum:
            raise RuntimeError(
                f"Migration V{m.version} ({m.path.name}) changed after it was applied. "
                "Applied migrations are immutable; create a new migration instead."
            )
    return [m for m in migrations if m.version not in applied]


def render(sql_text: str, variables: dict[str, str]) -> str:
    for key, value in variables.items():
        sql_text = sql_text.replace("{{" + key + "}}", value)
    unresolved = re.findall(r"\{\{(\w+)\}\}", sql_text)
    if unresolved:
        raise ValueError(f"Unresolved template variables: {sorted(set(unresolved))}")
    return sql_text


def _variables(database: str | None = None) -> dict[str, str]:
    s = get_settings()
    return {"database": database or s.sf_database, "engineer_user": s.sf_user}


def apply_account(dry_run: bool) -> None:
    for path in sorted(ACCOUNT_DIR.glob("*.sql")):
        sql = render(path.read_text(), _variables())
        if dry_run:
            print(f"-- {path.name}\n{sql}")
            continue
        with snowflake(role="ACCOUNTADMIN", warehouse=None, database=None) as conn:
            cur = conn.cursor()
            for statement in split_statements(sql):
                cur.execute(statement)
        print(f"applied {path.name}")


def _applied(cur) -> dict[str, str]:
    cur.execute("SELECT VERSION, CHECKSUM FROM OPS.SCHEMA_HISTORY")
    return {row[0]: row[1] for row in cur.fetchall()}


def apply_up(dry_run: bool, database: str | None = None) -> None:
    """Apply pending migrations to the configured database, or to `database` (used by the CI test database)."""
    migrations = discover()
    target = database or "default"
    with snowflake(role="BASEBALL_ENGINEER", warehouse="BASEBALL_TRANSFORM_WH", database=target) as conn:
        cur = conn.cursor()
        for statement in BOOTSTRAP:
            cur.execute(statement)
        pending = plan(migrations, _applied(cur))
        if not pending:
            print("Schema is up to date.")
            return
        for m in pending:
            sql = render(m.path.read_text(), _variables(database))
            if dry_run:
                print(f"-- would apply V{m.version} {m.path.name}")
                continue
            started = time.monotonic()
            for statement in split_statements(sql):
                cur.execute(statement)
            elapsed_ms = int((time.monotonic() - started) * 1000)
            cur.execute(
                "INSERT INTO OPS.SCHEMA_HISTORY SELECT %s, %s, %s, %s, CURRENT_USER(), CURRENT_TIMESTAMP(), %s",
                (m.version, m.description, m.path.name, m.checksum, elapsed_ms),
            )
            print(f"applied V{m.version} {m.path.name}")


def status() -> None:
    migrations = discover()
    with snowflake(role="BASEBALL_ENGINEER", warehouse="BASEBALL_TRANSFORM_WH") as conn:
        cur = conn.cursor()
        for statement in BOOTSTRAP:
            cur.execute(statement)
        applied = _applied(cur)
    for m in migrations:
        state = "applied" if m.version in applied else "pending"
        if m.version in applied and applied[m.version] != m.checksum:
            state = "CHANGED AFTER APPLY"
        print(f"V{m.version}  {state:<20} {m.path.name}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["account", "up", "status"])
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    if args.command == "account":
        apply_account(args.dry_run)
    elif args.command == "up":
        apply_up(args.dry_run)
    else:
        status()
    return 0


if __name__ == "__main__":
    sys.exit(main())
