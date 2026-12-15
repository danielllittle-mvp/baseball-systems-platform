"""Daily MLB Stats API 40-man rosters for all 30 clubs -> BRONZE (JSON) -> new GOLD release.

The roster refresh publishes a complete GOLD release (the live release cloned, with a
rebuilt CURRENT_ROSTERS) by the same checked, atomic schema swap as the daily migration.
Both share the single-slot gold_release pool, so two releases are never built at once.

Uses the run's logical date as the roster date, so `airflow dags backfill` can
rebuild roster history for any range of dates (for example, all of spring training).
"""

from __future__ import annotations

from datetime import date, datetime

from airflow.decorators import dag, task
from common import DEFAULT_ARGS


@dag(
    dag_id="mlb_rosters_daily",
    schedule="30 13 * * *",
    start_date=datetime(2026, 2, 15),
    catchup=False,  # enable, or run `airflow dags backfill`, to load history
    max_active_runs=3,
    default_args=DEFAULT_ARGS,
    tags=["mlb-stats-api", "ingestion", "json"],
    doc_md=__doc__,
)
def mlb_rosters_daily():
    @task
    def load_rosters(ds: str) -> int:
        from bbdp.pipelines import ALL_MLB_TEAM_IDS, mlb_rosters

        return mlb_rosters(date.fromisoformat(ds), ALL_MLB_TEAM_IDS, triggered_by="airflow")

    @task(pool="gold_release")
    def refresh_current_rosters(_teams: int) -> str:
        from bbdp.pipelines import step_refresh_current_rosters

        return step_refresh_current_rosters(triggered_by="airflow")

    refresh_current_rosters(load_rosters("{{ ds }}"))


mlb_rosters_daily()
