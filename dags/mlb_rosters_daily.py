"""Daily MLB Stats API 40-man rosters for all 30 clubs -> BRONZE (JSON) -> GOLD.CURRENT_ROSTERS.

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

    @task
    def refresh_current_rosters(_teams: int) -> None:
        from bbdp.config import REPO_ROOT
        from bbdp.connections import snowflake, split_statements

        sql = (REPO_ROOT / "snowflake" / "transform" / "gold" / "040_current_rosters.sql").read_text()
        with snowflake(role="BASEBALL_ENGINEER", warehouse="BASEBALL_TRANSFORM_WH") as conn:
            cur = conn.cursor()
            for statement in split_statements(sql.replace("{{gold}}", "GOLD")):
                cur.execute(statement)

    refresh_current_rosters(load_rosters("{{ ds }}"))


mlb_rosters_daily()
