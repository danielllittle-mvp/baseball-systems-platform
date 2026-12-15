"""Source-to-target reconciliation: SQL Server (legacy) versus Snowflake BRONZE.

For every table and partition (season), compare row counts and the sums of key
measures.  Results are written to OPS.RECONCILIATION_RESULTS; any mismatch stops
the pipeline before SILVER and GOLD are rebuilt, which is the cutover gate.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from bbdp.catalog import TABLES, LegacyTable


@dataclass(frozen=True)
class Check:
    table: str
    partition: str
    metric: str
    source: Decimal
    target: Decimal

    @property
    def status(self) -> str:
        return "MATCH" if self.source == self.target else "MISMATCH"


def source_query(table: LegacyTable) -> str:
    part = f"CAST([{table.partition_column}] AS VARCHAR(20))" if table.partition_column else "'ALL'"
    sums = "".join(f", SUM(CAST([{m}] AS BIGINT))" for m in table.measures)
    group = f" GROUP BY [{table.partition_column}]" if table.partition_column else ""
    return f"SELECT {part} AS part, COUNT_BIG(*){sums} FROM {table.legacy_fqn}{group}"


def target_query(table: LegacyTable) -> str:
    part = f"TO_VARCHAR(TRY_TO_NUMBER({table.partition_column.upper()}))" if table.partition_column else "'ALL'"
    sums = "".join(f", SUM(TRY_TO_NUMBER({m.upper()}))" for m in table.measures)
    group = " GROUP BY 1" if table.partition_column else ""
    return (
        f"SELECT {part} AS part, COUNT(*){sums} FROM BRONZE.{table.bronze_name.upper()} "
        f"WHERE _BATCH_ID = %(batch_id)s{group}"
    )


def _index(rows) -> dict[str, list[Decimal]]:
    return {str(r[0]): [Decimal(v or 0) for v in r[1:]] for r in rows}


def compare(table: LegacyTable, source_rows, target_rows) -> list[Check]:
    src, tgt = _index(source_rows), _index(target_rows)
    metrics = ["ROW_COUNT"] + [f"SUM({m})" for m in table.measures]
    zero = [Decimal(0)] * len(metrics)
    checks = []
    for part in sorted(set(src) | set(tgt)):
        s_vals, t_vals = src.get(part, zero), tgt.get(part, zero)
        for metric, s_val, t_val in zip(metrics, s_vals, t_vals, strict=True):
            checks.append(Check(table.bronze_name, part, metric, s_val, t_val))
    return checks


def reconcile(mssql_conn, sf_conn, run_id: str, batch_id: str, tables: list[LegacyTable] | None = None) -> list[Check]:
    all_checks: list[Check] = []
    ms_cur, sf_cur = mssql_conn.cursor(), sf_conn.cursor()
    for table in tables or TABLES:
        ms_cur.execute(source_query(table))
        sf_cur.execute(target_query(table), {"batch_id": batch_id})
        all_checks.extend(compare(table, ms_cur.fetchall(), sf_cur.fetchall()))
    rows = [(run_id, batch_id, c.table, c.partition, c.metric, c.source, c.target, c.status) for c in all_checks]
    for i in range(0, len(rows), 5000):
        sf_cur.executemany(
            "INSERT INTO OPS.RECONCILIATION_RESULTS (RUN_ID, BATCH_ID, TABLE_NAME, PARTITION_VALUE, METRIC, "
            "SOURCE_VALUE, TARGET_VALUE, STATUS, CHECKED_AT) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ)",
            rows[i : i + 5000],
        )
    return all_checks


def summarize(checks: list[Check]) -> tuple[int, list[Check]]:
    mismatches = [c for c in checks if c.status == "MISMATCH"]
    return len(checks), mismatches
