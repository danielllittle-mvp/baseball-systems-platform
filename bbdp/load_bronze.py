"""Load extracted files into Snowflake BRONZE with PUT + COPY INTO.

Loads are idempotent per batch: re-running a batch deletes that batch's rows
first and reloads with FORCE = TRUE, so a failed run can simply be retried.
"""

from __future__ import annotations

from pathlib import Path

from bbdp.catalog import TABLES, LegacyTable

STAGE = "@BRONZE.LANDING"


def copy_statement(table: LegacyTable, stage_path: str, batch_id: str) -> str:
    positions = ", ".join(f"t.${i}" for i in range(1, len(table.column_names) + 1))
    target_cols = ", ".join(c.upper() for c in table.column_names)
    return (
        f"COPY INTO BRONZE.{table.bronze_name.upper()} "
        f"({target_cols}, _BATCH_ID, _SOURCE_FILE, _SOURCE_ROW, _LOADED_AT)\n"
        f"FROM (SELECT {positions}, '{batch_id}', METADATA$FILENAME, METADATA$FILE_ROW_NUMBER, "
        f"CURRENT_TIMESTAMP()::TIMESTAMP_NTZ FROM {stage_path} t)\n"
        "FILE_FORMAT = (FORMAT_NAME = 'BRONZE.CSV_WITH_HEADER')\n"
        "ON_ERROR = ABORT_STATEMENT\n"
        "FORCE = TRUE"
    )


def load_table(conn, table: LegacyTable, local_file: Path, batch_id: str, expected_rows: int | None = None) -> int:
    """Replace this batch's rows for one table, atomically.

    The delete of any earlier attempt at the same batch and the COPY run in one explicit
    transaction, and the loaded row count is checked before COMMIT.  A re-run never
    duplicates rows, and a failed or short load leaves the table exactly as it was.
    """
    if not batch_id.replace("T", "").isdigit():
        raise ValueError(f"Unexpected batch id: {batch_id!r}")
    stage_dir = f"{STAGE}/legacy/{batch_id}"
    cur = conn.cursor()
    cur.execute(f"PUT 'file://{local_file.resolve().as_posix()}' {stage_dir} AUTO_COMPRESS = FALSE OVERWRITE = TRUE")
    cur.execute("BEGIN TRANSACTION")
    try:
        cur.execute(f"DELETE FROM BRONZE.{table.bronze_name.upper()} WHERE _BATCH_ID = %s", (batch_id,))
        cur.execute(copy_statement(table, f"{stage_dir}/{local_file.name}", batch_id))
        loaded = sum(int(row[3]) for row in cur.fetchall() if row and str(row[1]).upper() == "LOADED")
        if expected_rows is not None and loaded != expected_rows:
            raise RuntimeError(f"{table.bronze_name}: extracted {expected_rows:,} rows but COPY loaded {loaded:,}")
        cur.execute("COMMIT")
    except Exception:
        cur.execute("ROLLBACK")
        raise
    return loaded


def load_all(conn, extract_dir: Path, batch_id: str, manifest: dict) -> dict[str, int]:
    results = {}
    for table in TABLES:
        entry = manifest["tables"].get(table.bronze_name)
        if entry is None:
            continue
        results[table.bronze_name] = load_table(conn, table, extract_dir / entry["file"], batch_id, entry["rows"])
    return results
