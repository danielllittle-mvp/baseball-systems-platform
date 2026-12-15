"""Daily SQL Server -> Snowflake migration pipeline.

extract -> load_bronze -> reconcile (gate) -> build_check_publish:
  SILVER -> GOLD candidate -> data quality (gate) -> legacy report parity (gate) -> atomic release swap

Any failed gate stops the run and the current GOLD release stays live.  The checks and the
publish share one task, holding the single-slot gold_release pool, so no other release can
overwrite the candidate between them.

The batch id is the moment of extraction, assigned by the extract task and passed to the
others; clearing a downstream task reprocesses that same batch, and every step is idempotent
for its batch.  The run's logical date is not used: SQL Server holds only current data, so a
backfilled past date would label today's contents with an earlier extraction.  To republish
a past release, use `python -m bbdp.pipelines restore-release`, which rebuilds it from the
inputs recorded with it.  Each publication gets a new release id.
"""

from __future__ import annotations

from datetime import datetime

from airflow.decorators import dag, task
from common import DEFAULT_ARGS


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
    def extract() -> str:
        from bbdp.pipelines import step_extract

        return step_extract()["batch_id"]

    @task
    def load_bronze(batch_id: str) -> str:
        from bbdp.pipelines import step_load_bronze

        step_load_bronze(batch_id, triggered_by="airflow")
        return batch_id

    @task(retries=0)  # a mismatch is a data problem, not a transient failure: fail fast and alert
    def reconcile(batch_id: str) -> str:
        from bbdp.pipelines import step_reconcile

        step_reconcile(batch_id, triggered_by="airflow")
        return batch_id

    # retries=0: a failed data quality or parity gate is a data problem, not a transient failure.
    @task(retries=0, pool="gold_release")
    def build_check_publish(batch_id: str) -> str:
        from bbdp.pipelines import step_build_and_publish

        return step_build_and_publish(batch_id, triggered_by="airflow")

    build_check_publish(reconcile(load_bronze(extract())))


legacy_migration_daily()
