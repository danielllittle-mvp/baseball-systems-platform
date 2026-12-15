"""Stand up the legacy SQL Server database (BaseballOps) and seed it.

python -m bbdp.legacy setup     # database, schemas, tables, reporting views
python -m bbdp.legacy load      # load seed CSVs from data/lahman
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


def load_table(conn, table: LegacyTable, csv_path: Path) -> int:
    cur = conn.cursor()
    cur.execute(f"TRUNCATE TABLE {table.legacy_fqn}")
    types = dict(table.columns)
    col_list = ", ".join(f"[{c}]" for c in table.column_names)
    rows = 0
    with csv_path.open(newline="", encoding="utf-8") as fh:
        reader = csv.DictReader(fh)
        batch: list[str] = []
        for record in reader:
            values = ", ".join(_literal(record.get(c, ""), types[c]) for c in table.column_names)
            batch.append(f"({values})")
            if len(batch) == INSERT_BATCH:
                cur.execute(f"INSERT INTO {table.legacy_fqn} ({col_list}) VALUES {', '.join(batch)}")
                rows += len(batch)
                batch = []
        if batch:
            cur.execute(f"INSERT INTO {table.legacy_fqn} ({col_list}) VALUES {', '.join(batch)}")
            rows += len(batch)
    return rows


def load() -> None:
    s = get_settings()
    seed_dir = s.data_dir / "lahman"
    with mssql() as conn:
        for table in TABLES:
            started = time.monotonic()
            n = load_table(conn, table, seed_dir / table.csv_file)
            print(f"  {table.legacy_fqn:<28} {n:>9,} rows  ({time.monotonic() - started:.1f}s)")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["setup", "load"])
    args = parser.parse_args(argv)
    {"setup": setup, "load": load}[args.command]()
    return 0


if __name__ == "__main__":
    sys.exit(main())
