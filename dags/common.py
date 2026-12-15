"""Shared Airflow settings: retries, timeouts, and failure alerting."""

from __future__ import annotations

from datetime import timedelta


def alert_on_failure(context) -> None:
    """Send one alert per failed task with a link to its log."""
    from bbdp.runlog import alert

    ti = context["task_instance"]
    alert(
        f"Airflow task failed: {ti.dag_id}.{ti.task_id}",
        f"Run: {context.get('run_id')}\nTry: {ti.try_number}\nError: {context.get('exception')}\nLog: {ti.log_url}",
    )


DEFAULT_ARGS = {
    "owner": "data-engineering",
    "retries": 2,
    "retry_delay": timedelta(minutes=5),
    "retry_exponential_backoff": True,
    "max_retry_delay": timedelta(minutes=30),
    "execution_timeout": timedelta(hours=1),
    "on_failure_callback": alert_on_failure,
}
