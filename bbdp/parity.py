"""Report parity: legacy SQL Server reports versus their Snowflake GOLD rebuilds.

Parity is a publication gate.  It runs against the GOLD_STAGING candidate, after the
data quality checks and before the release swap: if a migrated report disagrees with
its legacy report, the release is not published and consumers keep the current one.
Each comparison aggregates the same metrics on both sides; every result is written to
OPS.PARITY_RESULTS.

A deliberate difference (for example, the migration corrects a known legacy defect)
would otherwise block every release, so it must be approved explicitly in
ACCEPTED_DIFFERENCES, with a reason and an approver.  Approved differences are
recorded as ACCEPTED, with the reason in NOTE; they never become silent.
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
class AcceptedDifference:
    """A reviewed, approved difference between a legacy report metric and its rebuild."""

    legacy_report: str
    metric: str
    reason: str
    approved_by: str
    approved_on: str  # ISO date

    @property
    def note(self) -> str:
        return f"Accepted difference: {self.reason} (approved by {self.approved_by}, {self.approved_on})"


# Changes to this list go through code review.  Empty: every metric must match.
ACCEPTED_DIFFERENCES: list[AcceptedDifference] = []


@dataclass(frozen=True)
class ParityResult:
    spec: ParitySpec
    metric: str
    legacy: Decimal | None
    snowflake: Decimal | None
    accepted: AcceptedDifference | None = None

    @property
    def matches(self) -> bool:
        if self.legacy is None and self.snowflake is None:
            return True
        if self.legacy is None or self.snowflake is None:
            return False
        return abs(self.legacy - self.snowflake) <= TOLERANCE

    @property
    def status(self) -> str:
        if self.matches:
            return "MATCH"
        return "ACCEPTED" if self.accepted else "MISMATCH"

    @property
    def blocks_publish(self) -> bool:
        return self.status == "MISMATCH"

    @property
    def note(self) -> str | None:
        return self.accepted.note if self.accepted and not self.matches else None


def _dec(value) -> Decimal | None:
    return None if value is None else Decimal(str(value))


def _accepted(spec: ParitySpec, metric: str) -> AcceptedDifference | None:
    return next((a for a in ACCEPTED_DIFFERENCES if a.legacy_report == spec.legacy_report and a.metric == metric), None)


def run_parity(mssql_conn, sf_conn, run_id: str, gold_schema: str = "GOLD") -> list[ParityResult]:
    """Compare every legacy report with its rebuild in `gold_schema` (GOLD_STAGING before a publish)."""
    if gold_schema not in ("GOLD", "GOLD_STAGING"):
        raise ValueError(f"Unexpected gold schema {gold_schema!r}")
    results = []
    ms_cur, sf_cur = mssql_conn.cursor(), sf_conn.cursor()
    for spec in SPECS:
        names = list(spec.metrics)
        table = spec.gold_table.replace("GOLD.", f"{gold_schema}.", 1)
        ms_cur.execute(f"SELECT {', '.join(spec.metrics[n][0] for n in names)} FROM {spec.legacy_report}")
        sf_cur.execute(f"SELECT {', '.join(spec.metrics[n][1] for n in names)} FROM {table}")
        ms_row, sf_row = ms_cur.fetchone(), sf_cur.fetchone()
        for i, name in enumerate(names):
            results.append(ParityResult(spec, name, _dec(ms_row[i]), _dec(sf_row[i]), _accepted(spec, name)))
    for r in results:
        sf_cur.execute(
            "INSERT INTO OPS.PARITY_RESULTS (RUN_ID, LEGACY_REPORT, GOLD_TABLE, METRIC, LEGACY_VALUE, "
            "SNOWFLAKE_VALUE, STATUS, NOTE, CHECKED_AT) "
            "SELECT %s, %s, %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ",
            (
                run_id,
                r.spec.legacy_report,
                r.spec.gold_table.replace("GOLD.", f"{gold_schema}.", 1),
                r.metric,
                r.legacy,
                r.snowflake,
                r.status,
                r.note,
            ),
        )
    return results
