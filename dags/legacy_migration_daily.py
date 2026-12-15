"""Daily SQL Server -> Snowflake migration pipeline.

extract -> load_bronze -> reconcile (cutover gate) -> build_silver_gold (DQ gate,
atomic GOLD release swap) -> report_parity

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

    @task(retries=1, pool="gold_release")  # one GOLD release is built and published at a time
    def build_silver_gold(batch_id: str) -> list[str]:
        from bbdp.pipelines import step_build_and_publish

        return step_build_and_publish(batch_id, triggered_by="airflow")

    @task(retries=0)
    def report_parity(_published: list[str]) -> None:
        from bbdp.pipelines import step_parity

        step_parity(triggered_by="airflow")

    rows = extract(BATCH_ID)
    loaded = load_bronze(BATCH_ID, rows)
    gate = reconcile(BATCH_ID, loaded)
    published = build_silver_gold(BATCH_ID)
    gate >> published
    report_parity(published)


legacy_migration_daily()
