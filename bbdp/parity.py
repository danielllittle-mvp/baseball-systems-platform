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

Totals alone can hide offsetting errors (one player's home runs credited to another
leaves every sum intact), so parity runs at several levels:

  Level 1-3  table availability, row counts and aggregate totals      SPECS
  Level 4    each season and each team-season                         DETAIL_SPECS
  Level 5    each player-season in the most recent seasons, and every DETAIL_SPECS
             multi-stint player-season (traded players: the riskiest rows)
  Level 6    baseball business rules, independent of the legacy       bbdp/dq/checks.yml
             reports (parity cannot catch a defect both systems share)

Exhaustive row-level reconciliation of all history is a later step; the targeted
player-season comparisons cover the recent data consumers use most and the known edge cases.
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
class DetailSpec:
    """A keyed comparison: the same rows on both sides, matched on `keys`, every value compared."""

    name: str
    level: str  # season, team-season, player-season
    legacy_report: str
    gold_table: str
    keys: tuple[str, ...]
    values: tuple[str, ...]
    legacy_sql: str  # selects keys then values, in order
    gold_sql: str  # the same, with {table} for the GOLD or GOLD_STAGING table


_BATTING_VALUES = (
    "games",
    "at_bats",
    "hits",
    "home_runs",
    "rbi",
    "walks",
    "strikeouts",
    "plate_appearances",
    "batting_avg",
)
_BATTING_COLUMNS = "player_id, season, " + ", ".join(_BATTING_VALUES)
_GOLD_BATTING_COLUMNS = "PLAYER_ID, SEASON, " + ", ".join(
    {
        "games": "GAMES",
        "at_bats": "AT_BATS",
        "hits": "HITS",
        "home_runs": "HOME_RUNS",
        "rbi": "RBI",
        "walks": "WALKS",
        "strikeouts": "STRIKEOUTS",
        "plate_appearances": "PLATE_APPEARANCES",
        "batting_avg": "BATTING_AVG",
    }[v]
    for v in _BATTING_VALUES
)
RECENT_SEASONS = 3

DETAIL_SPECS = [
    DetailSpec(
        "batting_by_season",
        "season",
        "reports.vw_player_season_batting",
        "GOLD.PLAYER_SEASON_BATTING",
        ("season",),
        ("player_seasons", "hits", "home_runs", "plate_appearances"),
        "SELECT season, COUNT_BIG(*), SUM(CAST(hits AS BIGINT)), SUM(CAST(home_runs AS BIGINT)), "
        "SUM(CAST(plate_appearances AS BIGINT)) FROM reports.vw_player_season_batting GROUP BY season",
        "SELECT SEASON, COUNT(*), SUM(HITS), SUM(HOME_RUNS), SUM(PLATE_APPEARANCES) FROM {table} GROUP BY SEASON",
    ),
    DetailSpec(
        "team_seasons",
        "team-season",
        "reports.vw_team_season_summary",
        "GOLD.TEAM_SEASON_SUMMARY",
        ("season", "team_id"),
        ("wins", "losses", "run_differential", "win_pct"),
        "SELECT season, team_id, wins, losses, run_differential, win_pct FROM reports.vw_team_season_summary",
        "SELECT SEASON, TEAM_ID, WINS, LOSSES, RUN_DIFFERENTIAL, WIN_PCT FROM {table}",
    ),
    DetailSpec(
        "recent_player_seasons",
        "player-season",
        "reports.vw_player_season_batting",
        "GOLD.PLAYER_SEASON_BATTING",
        ("player_id", "season"),
        _BATTING_VALUES,
        f"SELECT {_BATTING_COLUMNS} FROM reports.vw_player_season_batting "
        f"WHERE season > (SELECT MAX(season) - {RECENT_SEASONS} FROM reports.vw_player_season_batting)",
        f"SELECT {_GOLD_BATTING_COLUMNS} FROM {{table}} "
        f"WHERE SEASON > (SELECT MAX(SEASON) - {RECENT_SEASONS} FROM {{table}})",
    ),
    DetailSpec(
        "multi_stint_player_seasons",
        "player-season",
        "reports.vw_player_season_batting",
        "GOLD.PLAYER_SEASON_BATTING",
        ("player_id", "season"),
        _BATTING_VALUES,
        f"SELECT {_BATTING_COLUMNS} FROM reports.vw_player_season_batting WHERE stints > 1",
        f"SELECT {_GOLD_BATTING_COLUMNS} FROM {{table}} WHERE STINTS > 1",
    ),
]
MAX_RECORDED_DIFFERENCES = 25  # per comparison; the count of differing keys is always recorded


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


# Changes to this list go through code review.
_HR_LEADERS_CORRECTION = (
    "GOLD combines a player's stints with the same team in one season before ranking; the legacy "
    "view ranks each stint separately, listing such players twice and below their true total "
    "(design review DA-004).  Correctness is verified by the gold_hr_leaders_* business-rule checks"
)
ACCEPTED_DIFFERENCES: list[AcceptedDifference] = [
    AcceptedDifference(
        "reports.vw_team_season_hr_leaders", metric, _HR_LEADERS_CORRECTION, "Daniel Little", "2026-12-14"
    )
    for metric in ("row_count", "sum_home_runs", "rank_1_rows")
]


@dataclass(frozen=True)
class ParityResult:
    spec: ParitySpec | DetailSpec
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
    for detail in DETAIL_SPECS:
        results.extend(_compare_detail(ms_cur, sf_cur, detail, gold_schema))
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


def _key(values) -> str:
    return "/".join(str(v).strip() for v in values)


def _compare_detail(ms_cur, sf_cur, spec: DetailSpec, gold_schema: str) -> list[ParityResult]:
    """Match rows on their keys and compare every value; record the count and the first differences."""
    width = len(spec.keys)
    ms_cur.execute(spec.legacy_sql)
    legacy = {_key(r[:width]): r[width:] for r in ms_cur.fetchall()}
    sf_cur.execute(spec.gold_sql.format(table=spec.gold_table.replace("GOLD.", f"{gold_schema}.", 1)))
    gold = {_key(r[:width]): r[width:] for r in sf_cur.fetchall()}

    examples: list[ParityResult] = []
    differing = 0
    for key in sorted(legacy.keys() | gold.keys()):
        if key not in legacy or key not in gold:
            presence = (_dec(int(key in legacy)), _dec(int(key in gold)))
            found = [ParityResult(spec, f"{spec.name}[{key}].present", *presence)]
        else:
            found = [
                ParityResult(spec, f"{spec.name}[{key}].{column}", _dec(lv), _dec(gv))
                for column, lv, gv in zip(spec.values, legacy[key], gold[key], strict=True)
            ]
            found = [r for r in found if not r.matches]
        if found:
            differing += 1
            examples.extend(found[: max(0, MAX_RECORDED_DIFFERENCES - len(examples))])
    summary = [
        ParityResult(spec, f"{spec.name}.keys_compared", _dec(len(legacy)), _dec(len(gold))),
        ParityResult(spec, f"{spec.name}.differing_keys", _dec(0), _dec(differing), _accepted(spec, spec.name)),
    ]
    return summary + examples
