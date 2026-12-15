"""Stand up the legacy SQL Server database (BaseballOps) and seed it.

python -m bbdp.legacy setup     # database, schemas, tables, reporting views
python -m bbdp.legacy check     # validate the seed CSVs in data/lahman (no database needed)
python -m bbdp.legacy load      # load seed CSVs from data/lahman (validated; all or nothing)
"""

from __future__ import annotations

import argparse
import csv
import sys
import time
from pathlib import Path

from bbdp.catalog import TABLES, LegacyTable
from bbdp.config import REPO_ROOT, get_settings
from bbdp.connections import mssql, run_sql_script

INSERT_BATCH = 1000  # SQL Server's limit on rows in one VALUES list


def _mssql_type(sqltype: str) -> str:
    # Names and places include accented characters, so text is stored as Unicode.
    return "N" + sqltype if sqltype.startswith("VARCHAR") else sqltype


def table_ddl(table: LegacyTable) -> str:
    """CREATE TABLE for the legacy schema; primary key columns are NOT NULL."""
    pk_cols = set(table.primary_key)
    cols = ",\n    ".join(
        f"[{name}] {_mssql_type(sqltype)} {'NOT NULL' if name in pk_cols else 'NULL'}"
        for name, sqltype in table.columns
    )
    pk = ", ".join(f"[{c}]" for c in table.primary_key)
    return (
        f"IF OBJECT_ID('{table.legacy_fqn}', 'U') IS NULL\n"
        f"CREATE TABLE {table.legacy_fqn} (\n    {cols},\n"
        f"    CONSTRAINT PK_{table.legacy_name} PRIMARY KEY CLUSTERED ({pk})\n)"
    )


def setup() -> None:
    s = get_settings()
    with mssql(database="master") as conn:
        cur = conn.cursor()
        cur.execute(f"IF DB_ID('{s.mssql_database}') IS NULL CREATE DATABASE [{s.mssql_database}]")
    with mssql() as conn:
        cur = conn.cursor()
        for schema in sorted({t.legacy_schema for t in TABLES} | {"reports"}):
            cur.execute(f"IF SCHEMA_ID('{schema}') IS NULL EXEC('CREATE SCHEMA [{schema}]')")
        for table in TABLES:
            cur.execute(table_ddl(table))
        for path in sorted((REPO_ROOT / "legacy_sqlserver" / "ddl").glob("*.sql")):
            run_sql_script(conn, path.read_text())
    print(f"Legacy database {s.mssql_database} is ready.")


def _literal(value: str, sqltype: str) -> str:
    if value == "" or value is None:
        return "NULL"
    if sqltype.startswith(("INT", "DECIMAL")):
        float(value)  # validate: never interpolate a non-numeric value into SQL
        return value
    return "N'" + value.replace("'", "''") + "'"


class LegacyLoadError(RuntimeError):
    """A seed file failed validation or a load step failed; the legacy tables were not changed."""


def validate_file(table: LegacyTable, csv_path: Path) -> int:
    """Check that the file exists, has every catalog column, and holds only valid values.

    Returns the number of data rows.  Runs before any database statement, so a bad file
    can never leave a table truncated or half loaded.
    """
    if not csv_path.is_file():
        raise LegacyLoadError(f"{table.legacy_fqn}: seed file not found: {csv_path}")
    types = dict(table.columns)
    with csv_path.open(newline="", encoding="utf-8") as fh:
        reader = csv.DictReader(fh)
        missing = [c for c in table.column_names if c not in (reader.fieldnames or [])]
        if missing:
            raise LegacyLoadError(f"{table.legacy_fqn}: {csv_path.name} is missing columns {missing}")
        rows = 0
        for line, record in enumerate(reader, start=2):
            for c in table.column_names:
                try:
                    _literal(record.get(c, ""), types[c])
                except ValueError as exc:
                    raise LegacyLoadError(
                        f"{table.legacy_fqn}: {csv_path.name} line {line}, column {c}: invalid value {record[c]!r}"
                    ) from exc
            rows += 1
    if rows == 0:
        raise LegacyLoadError(f"{table.legacy_fqn}: {csv_path.name} has no data rows")
    return rows


def _stage_name(table: LegacyTable) -> str:
    return f"#stage_{table.legacy_name}"


def stage_table(conn, table: LegacyTable, csv_path: Path) -> int:
    """Load a validated file into a session temporary table shaped like the target."""
    cur = conn.cursor()
    stage = _stage_name(table)
    col_list = ", ".join(f"[{c}]" for c in table.column_names)
    cur.execute(f"IF OBJECT_ID('tempdb..{stage}') IS NOT NULL DROP TABLE {stage}")
    cur.execute(f"SELECT TOP 0 {col_list} INTO {stage} FROM {table.legacy_fqn}")
    types = dict(table.columns)
    rows = 0
    with csv_path.open(newline="", encoding="utf-8") as fh:
        batch: list[str] = []
        for record in csv.DictReader(fh):
            batch.append("(" + ", ".join(_literal(record.get(c, ""), types[c]) for c in table.column_names) + ")")
            if len(batch) == INSERT_BATCH:
                cur.execute(f"INSERT INTO {stage} ({col_list}) VALUES {', '.join(batch)}")
                rows += len(batch)
                batch = []
        if batch:
            cur.execute(f"INSERT INTO {stage} ({col_list}) VALUES {', '.join(batch)}")
            rows += len(batch)
    return rows


def _count(cur, relation: str) -> int:
    cur.execute(f"SELECT COUNT(*) FROM {relation}")
    return int(cur.fetchone()[0])


def load_all(conn, seed_dir: Path, tables: list[LegacyTable] | None = None) -> dict[str, int]:
    """Replace every legacy table from its seed file, all or nothing.

    1. Validate every file (existence, columns, values) before touching the database.
    2. Load each file into a temporary staging table and check its row count.
    3. In one explicit transaction, truncate and reload every target from staging, check
       each target's row count, and commit.  Any error rolls the whole load back, so the
       legacy tables keep their previous contents.
    """
    tables = tables or TABLES
    expected = {t.legacy_fqn: validate_file(t, seed_dir / t.csv_file) for t in tables}

    cur = conn.cursor()
    for t in tables:
        staged = stage_table(conn, t, seed_dir / t.csv_file)
        if staged != expected[t.legacy_fqn] or _count(cur, _stage_name(t)) != staged:
            raise LegacyLoadError(f"{t.legacy_fqn}: staged {staged} rows, expected {expected[t.legacy_fqn]}")

    cur.execute("SET XACT_ABORT ON")  # any statement error aborts and rolls back the transaction
    cur.execute("BEGIN TRANSACTION")
    try:
        for t in tables:
            col_list = ", ".join(f"[{c}]" for c in t.column_names)
            cur.execute(f"TRUNCATE TABLE {t.legacy_fqn}")
            cur.execute(f"INSERT INTO {t.legacy_fqn} ({col_list}) SELECT {col_list} FROM {_stage_name(t)}")
            loaded = _count(cur, t.legacy_fqn)
            if loaded != expected[t.legacy_fqn]:
                raise LegacyLoadError(f"{t.legacy_fqn}: loaded {loaded} rows, expected {expected[t.legacy_fqn]}")
        cur.execute("COMMIT TRANSACTION")
    except Exception:
        cur.execute("IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION")
        raise
    finally:
        for t in tables:
            cur.execute(f"IF OBJECT_ID('tempdb..{_stage_name(t)}') IS NOT NULL DROP TABLE {_stage_name(t)}")
    return expected


def check() -> None:
    """Validate every seed file without connecting to SQL Server."""
    seed_dir = get_settings().data_dir / "lahman"
    for table in TABLES:
        rows = validate_file(table, seed_dir / table.csv_file)
        print(f"  {table.csv_file:<24} {rows:>9,} rows  valid")
    print(f"All {len(TABLES)} seed files are valid.")


def load() -> None:
    s = get_settings()
    started = time.monotonic()
    with mssql() as conn:
        counts = load_all(conn, s.data_dir / "lahman")
    for fqn, n in counts.items():
        print(f"  {fqn:<28} {n:>9,} rows")
    print(f"Loaded {len(counts)} tables in one transaction ({time.monotonic() - started:.1f}s).")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["setup", "check", "load"])
    args = parser.parse_args(argv)
    {"setup": setup, "check": check, "load": load}[args.command]()
    return 0


if __name__ == "__main__":
    sys.exit(main())
