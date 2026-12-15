"""Daily external vendor feed: Chadwick person register (player id mappings).

wait_for_file (sensor, reschedule mode) -> validate_and_load

* Late feed: the sensor times out after FEED_DEADLINE_HOURS, records LATE in
  OPS.FEED_ARRIVALS, and alerts once.
* Invalid feed: the file is quarantined, QUARANTINED is recorded, and the task
  fails without retries (retrying a bad file cannot fix it).
* catchup=True lets a missed date be backfilled once the vendor redelivers.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta

from airflow.decorators import dag, task
from airflow.sensors.python import PythonSensor
from common import DEFAULT_ARGS

FEED_DEADLINE_HOURS = 6


def _arrived(ds: str) -> bool:
    from bbdp.pipelines import feed_has_arrived

    return feed_has_arrived(date.fromisoformat(ds))


def _late(context) -> None:
    from bbdp.pipelines import record_feed_late

    record_feed_late(date.fromisoformat(context["ds"]))


@dag(
    dag_id="vendor_register_feed",
    schedule="0 5 * * *",
    start_date=datetime(2026, 12, 1),
    catchup=True,
    max_active_runs=1,
    default_args=DEFAULT_ARGS,
    tags=["vendor", "ingestion", "identifiers"],
    doc_md=__doc__,
)
def vendor_register_feed():
    wait_for_file = PythonSensor(
        task_id="wait_for_file",
        python_callable=_arrived,
        op_kwargs={"ds": "{{ ds }}"},
        mode="reschedule",  # frees the worker slot between checks
        poke_interval=timedelta(minutes=10).total_seconds(),
        timeout=timedelta(hours=FEED_DEADLINE_HOURS).total_seconds(),
        retries=0,
        on_failure_callback=_late,
    )

    @task(retries=0)
    def validate_and_load(ds: str) -> int:
        from bbdp.pipelines import vendor_register

        return vendor_register(date.fromisoformat(ds), triggered_by="airflow")

    wait_for_file >> validate_and_load("{{ ds }}")


vendor_register_feed()
