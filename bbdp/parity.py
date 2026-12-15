"""Report parity: legacy SQL Server reports versus their Snowflake GOLD rebuilds.

Before a downstream report, model, or app is cut over from a legacy view to a
GOLD table, both must agree.  Each comparison aggregates the same metrics on
both sides; results are written to OPS.PARITY_RESULTS.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

TOLERANCE = Decimal("0.01")  # rounding differences between engines on 3-decimal rates


@dataclass(frozen=True)
class ParitySpec:
    legacy_report: str
    gold_table: str
    metrics: dict[str, tuple[str, str]]  # name -> (SQL Server expression, Snowflake expression)


SPECS = [
    ParitySpec(
        "reports.vw_team_season_summary",
        "GOLD.TEAM_SEASON_SUMMARY",
        {
            "row_count": ("COUNT_BIG(*)", "COUNT(*)"),
            "sum_wins": ("SUM(CAST(wins AS BIGINT))", "SUM(WINS)"),
            "sum_run_differential": ("SUM(CAST(run_differential AS BIGINT))", "SUM(RUN_DIFFERENTIAL)"),
            "avg_win_pct": ("AVG(CAST(win_pct AS DECIMAL(10,6)))", "AVG(WIN_PCT)"),
            "sum_pythag_wins": ("SUM(CAST(pythag_wins AS DECIMAL(18,1)))", "SUM(PYTHAG_WINS)"),
            "distinct_franchises": ("COUNT(DISTINCT franchise_id)", "COUNT(DISTINCT FRANCHISE_ID)"),
        },
    ),
    ParitySpec(
        "reports.vw_player_season_batting",
        "GOLD.PLAYER_SEASON_BATTING",
        {
            "row_count": ("COUNT_BIG(*)", "COUNT(*)"),
            "sum_hits": ("SUM(CAST(hits AS BIGINT))", "SUM(HITS)"),
            "sum_home_runs": ("SUM(CAST(home_runs AS BIGINT))", "SUM(HOME_RUNS)"),
            "sum_plate_appearances": ("SUM(CAST(plate_appearances AS BIGINT))", "SUM(PLATE_APPEARANCES)"),
            "avg_batting_avg": ("AVG(CAST(batting_avg AS DECIMAL(10,6)))", "AVG(BATTING_AVG)"),
            "avg_on_base_pct": ("AVG(CAST(on_base_pct AS DECIMAL(10,6)))", "AVG(ON_BASE_PCT)"),
            "avg_slugging_pct": ("AVG(CAST(slugging_pct AS DECIMAL(10,6)))", "AVG(SLUGGING_PCT)"),
        },
    ),
    ParitySpec(
        "reports.vw_team_season_hr_leaders",
        "GOLD.TEAM_SEASON_HR_LEADERS",
        {
            "row_count": ("COUNT_BIG(*)", "COUNT(*)"),
            "sum_home_runs": ("SUM(CAST(home_runs AS BIGINT))", "SUM(HOME_RUNS)"),
            "rank_1_rows": (
                "SUM(CASE WHEN hr_rank = 1 THEN 1 ELSE 0 END)",
                "SUM(CASE WHEN HR_RANK = 1 THEN 1 ELSE 0 END)",
            ),
        },
    ),
]


@dataclass(frozen=True)
class ParityResult:
    spec: ParitySpec
    metric: str
    legacy: Decimal | None
    snowflake: Decimal | None

    @property
    def status(self) -> str:
        if self.legacy is None and self.snowflake is None:
            return "MATCH"
        if self.legacy is None or self.snowflake is None:
            return "MISMATCH"
        return "MATCH" if abs(self.legacy - self.snowflake) <= TOLERANCE else "MISMATCH"


def _dec(value) -> Decimal | None:
    return None if value is None else Decimal(str(value))


def run_parity(mssql_conn, sf_conn, run_id: str) -> list[ParityResult]:
    results = []
    ms_cur, sf_cur = mssql_conn.cursor(), sf_conn.cursor()
    for spec in SPECS:
        names = list(spec.metrics)
        ms_cur.execute(f"SELECT {', '.join(spec.metrics[n][0] for n in names)} FROM {spec.legacy_report}")
        sf_cur.execute(f"SELECT {', '.join(spec.metrics[n][1] for n in names)} FROM {spec.gold_table}")
        ms_row, sf_row = ms_cur.fetchone(), sf_cur.fetchone()
        for i, name in enumerate(names):
            results.append(ParityResult(spec, name, _dec(ms_row[i]), _dec(sf_row[i])))
    for r in results:
        sf_cur.execute(
            "INSERT INTO OPS.PARITY_RESULTS (RUN_ID, LEGACY_REPORT, GOLD_TABLE, METRIC, LEGACY_VALUE, "
            "SNOWFLAKE_VALUE, STATUS, CHECKED_AT) "
            "SELECT %s, %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ",
            (run_id, r.spec.legacy_report, r.spec.gold_table, r.metric, r.legacy, r.snowflake, r.status),
        )
    return results
