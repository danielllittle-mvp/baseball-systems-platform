"""Daily SQL Server -> Snowflake migration pipeline.

extract -> load_bronze -> reconcile (gate) -> build_check_publish:
  SILVER -> GOLD candidate -> data quality (gate) -> legacy report parity (gate) -> atomic release swap

Any failed gate stops the run and the current GOLD release stays live.  The checks and the
publish share one task, holding the single-slot gold_release pool, so no other release can
overwrite the candidate between them.

The batch id is the run's logical timestamp, so re-running or backfilling a date
reprocesses exactly that batch; every step is idempotent for its batch.
"""

from __future__ import annotations

from datetime import datetime

from airflow.decorators import dag, task
from common import DEFAULT_ARGS

BATCH_ID = "{{ ts_nodash }}"  # e.g. 20261214T060000, matches bbdp.runlog.new_batch_id()


@dag(
    dag_id="legacy_migration_daily",
    schedule="0 6 * * *",
    start_date=datetime(2026, 12, 1),
    catchup=False,
    max_active_runs=1,
    default_args=DEFAULT_ARGS,
    tags=["migration", "sql-server", "snowflake", "medallion"],
    doc_md=__doc__,
)
def legacy_migration_daily():
    @task
    def extract(batch_id: str) -> dict:
        from bbdp.pipelines import step_extract

        manifest = step_extract(batch_id)
        return {name: entry["rows"] for name, entry in manifest["tables"].items()}

    @task
    def load_bronze(batch_id: str, _rows: dict) -> dict:
        from bbdp.pipelines import step_load_bronze

        return step_load_bronze(batch_id, triggered_by="airflow")

    @task(retries=0)  # a mismatch is a data problem, not a transient failure: fail fast and alert
    def reconcile(batch_id: str, _loaded: dict) -> None:
        from bbdp.pipelines import step_reconcile

        step_reconcile(batch_id, triggered_by="airflow")

    # retries=0: a failed data quality or parity gate is a data problem, not a transient failure.
    @task(retries=0, pool="gold_release")
    def build_check_publish(batch_id: str) -> list[str]:
        from bbdp.pipelines import step_build_and_publish

        return step_build_and_publish(batch_id, triggered_by="airflow")

    rows = extract(BATCH_ID)
    loaded = load_bronze(BATCH_ID, rows)
    gate = reconcile(BATCH_ID, loaded)
    published = build_check_publish(BATCH_ID)
    gate >> published


legacy_migration_daily()
