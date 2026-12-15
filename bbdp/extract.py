"""Extract legacy SQL Server tables to gzip CSV files for loading into BRONZE.

Files are written in catalog column order with a header row, one file per table,
under data/extracts/<batch_id>/, with a manifest.json of row counts.
"""

from __future__ import annotations

import csv
import gzip
import json
from decimal import Decimal
from pathlib import Path

from bbdp.catalog import TABLES, LegacyTable
from bbdp.config import get_settings
from bbdp.connections import mssql

FETCH_SIZE = 10_000


def _fmt(value) -> str:
    if value is None:
        return ""
    if isinstance(value, Decimal):
        return format(value.normalize(), "f")
    return str(value)


def extract_table(conn, table: LegacyTable, out_dir: Path) -> tuple[Path, int]:
    cols = ", ".join(f"[{c}]" for c in table.column_names)
    order = ", ".join(f"[{c}]" for c in table.primary_key)
    cur = conn.cursor()
    cur.execute(f"SELECT {cols} FROM {table.legacy_fqn} ORDER BY {order}")
    target = out_dir / f"{table.bronze_name}.csv.gz"
    rows = 0
    with gzip.open(target, "wt", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh, quoting=csv.QUOTE_MINIMAL)
        writer.writerow(table.column_names)
        while True:
            chunk = cur.fetchmany(FETCH_SIZE)
            if not chunk:
                break
            writer.writerows([_fmt(v) for v in row] for row in chunk)
            rows += len(chunk)
    return target, rows


def extract_all(batch_id: str, tables: list[LegacyTable] | None = None) -> dict:
    out_dir = get_settings().data_dir / "extracts" / batch_id
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest = {"batch_id": batch_id, "tables": {}}
    with mssql() as conn:
        for table in tables or TABLES:
            path, rows = extract_table(conn, table, out_dir)
            manifest["tables"][table.bronze_name] = {"file": path.name, "rows": rows}
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2))
    return manifest
