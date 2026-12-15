"""Legacy report parity is a publication gate: it runs against the GOLD_STAGING candidate
after the data quality checks and before the release swap, and an unapproved mismatch
stops the release.  SQL Server and Snowflake are replaced by fakes."""

from __future__ import annotations

import contextlib
import re
from datetime import date
from decimal import Decimal

import pytest

from bbdp import parity, pipelines


class FakeCursor:
    """Answers each parity SELECT with fixed values, and records every statement."""

    def __init__(self, values: dict[str, list], log: list[str], details: dict[str, list[tuple]]):
        self.values, self.log, self.details, self._row, self._rows = values, log, details, None, []

    def execute(self, sql, params=None):
        self.log.append(sql if params is None else f"{sql} {params}")
        self._rows = self.details.get(sql, [])
        if m := re.search(r"FROM (\S+)$", sql):
            self._row = self.values.get(m.group(1))
        return self

    def fetchone(self):
        return self._row

    def fetchall(self):
        return self._rows


class FakeConn:
    def __init__(self, values, log, details=None):
        self._cursor = FakeCursor(values, log, details or {})

    def cursor(self):
        return self._cursor


def legacy_values(spec):
    return [Decimal(10)] * len(spec.metrics)


def detail_rows(spec) -> list[tuple]:
    """Two identical keyed rows per comparison unless a test overrides one side."""
    keys = [("aardsda01", 2025), ("abreujo02", 2025)] if len(spec.keys) == 2 else [(2024,), (2025,)]
    return [(*k, *[Decimal(10)] * len(spec.values)) for k in keys]


def connections(
    snowflake_overrides: dict[tuple[str, str], Decimal] | None = None,
    schema="GOLD_STAGING",
    legacy_details: dict[str, list[tuple]] | None = None,
    gold_details: dict[str, list[tuple]] | None = None,
):
    log: list[str] = []
    ms = {spec.legacy_report: legacy_values(spec) for spec in parity.SPECS}
    sf = {}
    for spec in parity.SPECS:
        row = legacy_values(spec)
        for i, metric in enumerate(spec.metrics):
            if snowflake_overrides and (spec.legacy_report, metric) in snowflake_overrides:
                row[i] = snowflake_overrides[(spec.legacy_report, metric)]
        sf[spec.gold_table.replace("GOLD.", f"{schema}.")] = row
    ms_details, sf_details = {}, {}
    for d in parity.DETAIL_SPECS:
        ms_details[d.legacy_sql] = (legacy_details or {}).get(d.name, detail_rows(d))
        gold_sql = d.gold_sql.format(table=d.gold_table.replace("GOLD.", f"{schema}."))
        sf_details[gold_sql] = (gold_details or {}).get(d.name, detail_rows(d))
    return FakeConn(ms, log, ms_details), FakeConn(sf, log, sf_details), log


def test_parity_reads_the_candidate_and_records_every_metric():
    ms, sf, log = connections()
    results = parity.run_parity(ms, sf, "run-1", "GOLD_STAGING")
    assert all(r.status == "MATCH" for r in results)
    selects = [s for s in log if s.startswith("SELECT") and "FROM GOLD" in s]
    assert selects and all("FROM GOLD_STAGING." in s for s in selects)
    inserts = [s for s in log if s.startswith("INSERT INTO OPS.PARITY_RESULTS")]
    # every aggregate metric, plus keys compared and differing keys for each keyed comparison
    assert len(inserts) == sum(len(s.metrics) for s in parity.SPECS) + 2 * len(parity.DETAIL_SPECS)


def _player_rows(hr_a: int, hr_b: int) -> list[tuple]:
    values = len(parity.DETAIL_SPECS[2].values)
    hr = parity.DETAIL_SPECS[2].values.index("home_runs")
    rows = []
    for player, home_runs in (("playerA", hr_a), ("playerB", hr_b)):
        v = [Decimal(10)] * values
        v[hr] = Decimal(home_runs)
        rows.append((player, 2025, *v))
    return rows


def test_offsetting_player_errors_are_caught_although_every_total_matches():
    """Design review DA-008: legacy A=30, B=20; migrated A=20, B=30; total 50 on both sides."""
    ms, sf, log = connections(
        legacy_details={"recent_player_seasons": _player_rows(30, 20)},
        gold_details={"recent_player_seasons": _player_rows(20, 30)},
    )
    results = parity.run_parity(ms, sf, "run-1", "GOLD_STAGING")
    assert all(r.status == "MATCH" for r in results if r.spec in parity.SPECS)  # aggregates cannot see it
    by_metric = {r.metric: r for r in results}
    assert by_metric["recent_player_seasons.differing_keys"].snowflake == 2
    assert by_metric["recent_player_seasons.differing_keys"].blocks_publish
    example = by_metric["recent_player_seasons[playerA/2025].home_runs"]
    assert (example.legacy, example.snowflake) == (30, 20)
    assert any("recent_player_seasons[playerB/2025].home_runs" in s for s in log)  # recorded in OPS


def test_a_row_missing_on_one_side_blocks():
    ms, sf, _ = connections(gold_details={"team_seasons": detail_rows(parity.DETAIL_SPECS[1])[:1]})
    by_metric = {r.metric: r for r in parity.run_parity(ms, sf, "run-1", "GOLD_STAGING")}
    assert by_metric["team_seasons.keys_compared"].blocks_publish
    assert by_metric["team_seasons[abreujo02/2025].present"].legacy == 1
    assert by_metric["team_seasons[abreujo02/2025].present"].snowflake == 0


def test_recorded_differences_are_capped_but_all_are_counted(monkeypatch):
    monkeypatch.setattr(parity, "MAX_RECORDED_DIFFERENCES", 3)
    spec = parity.DETAIL_SPECS[3]
    legacy = [(f"p{i:03d}", 2020, *[Decimal(1)] * len(spec.values)) for i in range(10)]
    gold = [(f"p{i:03d}", 2020, *[Decimal(2)] * len(spec.values)) for i in range(10)]
    ms, sf, _ = connections(legacy_details={spec.name: legacy}, gold_details={spec.name: gold})
    results = [r for r in parity.run_parity(ms, sf, "run-1", "GOLD_STAGING") if r.spec is spec]
    assert next(r for r in results if r.metric.endswith(".differing_keys")).snowflake == 10
    assert len([r for r in results if "[" in r.metric]) == 3


def test_parity_covers_season_team_season_and_player_season_levels():
    assert {d.level for d in parity.DETAIL_SPECS} == {"season", "team-season", "player-season"}
    assert any("stints > 1" in d.legacy_sql for d in parity.DETAIL_SPECS)  # traded players, every season


def test_hr_leaderboard_correction_is_accepted_and_documented():
    report = "reports.vw_team_season_hr_leaders"
    ms, sf, _ = connections({(report, "row_count"): Decimal(9)})
    result = next(
        r
        for r in parity.run_parity(ms, sf, "run-1", "GOLD_STAGING")
        if r.metric == "row_count" and r.spec.legacy_report == report
    )
    assert result.status == "ACCEPTED" and "DA-004" in result.note


def test_mismatch_blocks_and_tolerance_absorbs_rounding():
    report = parity.SPECS[1].legacy_report
    ms, sf, _ = connections({(report, "sum_hits"): Decimal(11), (report, "avg_batting_avg"): Decimal("10.004")})
    by_metric = {(r.spec.legacy_report, r.metric): r for r in parity.run_parity(ms, sf, "run-1", "GOLD_STAGING")}
    assert by_metric[(report, "sum_hits")].blocks_publish
    assert by_metric[(report, "avg_batting_avg")].status == "MATCH"


def test_an_approved_difference_is_recorded_but_does_not_block(monkeypatch):
    report = parity.SPECS[0].legacy_report
    approved = parity.AcceptedDifference(
        report, "sum_wins", "legacy view double-counts 1981 split season", "R&D lead", "2026-12-14"
    )
    monkeypatch.setattr(parity, "ACCEPTED_DIFFERENCES", [approved])
    ms, sf, log = connections({(report, "sum_wins"): Decimal(12)})
    result = next(
        r
        for r in parity.run_parity(ms, sf, "run-1", "GOLD_STAGING")
        if r.metric == "sum_wins" and r.spec.legacy_report == report
    )
    assert result.status == "ACCEPTED" and not result.blocks_publish
    assert "approved by R&D lead" in result.note
    assert any("'ACCEPTED'" in s and "double-counts" in s for s in log)


def test_unexpected_schema_is_rejected():
    ms, sf, _ = connections()
    with pytest.raises(ValueError):
        parity.run_parity(ms, sf, "run-1", "SILVER")


def test_accepted_differences_are_complete_and_refer_to_real_metrics():
    metrics = {(s.legacy_report, m) for s in parity.SPECS for m in s.metrics}
    for a in parity.ACCEPTED_DIFFERENCES:
        assert (a.legacy_report, a.metric) in metrics
        assert a.reason.strip() and a.approved_by.strip()
        date.fromisoformat(a.approved_on)


# ------------------------------------------------------------------ pipeline ordering
class FakeRun:
    run_id = "run-1"

    def __init__(self, order):
        self.order = order

    @contextlib.contextmanager
    def step(self, name):
        self.order.append(f"step:{name}")
        yield {}


@pytest.fixture()
def wired(monkeypatch):
    order: list[str] = []

    class Conn:
        def cursor(self):
            return self

    @contextlib.contextmanager
    def fake_conn(*_a, **_k):
        yield Conn()

    @contextlib.contextmanager
    def fake_run(*_a, **_k):
        yield FakeRun(order)

    monkeypatch.setattr(pipelines, "snowflake", fake_conn)
    monkeypatch.setattr(pipelines, "mssql", fake_conn)
    monkeypatch.setattr(pipelines, "pipeline_run", fake_run)
    monkeypatch.setattr(pipelines, "_check_candidate", lambda *a, **k: order.append("data_quality"))
    monkeypatch.setattr(pipelines.transform, "run_layer", lambda *a, **k: order.append(f"build:{a[1]}") or 1)
    monkeypatch.setattr(pipelines.transform, "begin_candidate", lambda *a: order.append("begin_candidate"))
    published = {}
    monkeypatch.setattr(
        pipelines.transform,
        "publish_release",
        lambda *a, **k: order.append("publish") or published.update(k) or ["X"],
    )
    monkeypatch.setattr(pipelines.transform, "require_published", lambda *a: order.append("require_published"))
    monkeypatch.setattr(pipelines.release_inputs, "resolve_full", lambda *a, **k: order.append("resolve_inputs") or [])
    monkeypatch.setattr(
        pipelines.release_inputs, "for_restoration", lambda *a, **k: order.append("recorded_inputs") or []
    )
    monkeypatch.setattr(pipelines.release_inputs, "write_candidate", lambda *a: order.append("write_inputs"))
    monkeypatch.setattr(
        pipelines.release_inputs,
        "silver_variables",
        lambda _i: {
            "batch_id": "20261201T050000",
            "vendor_feed_date": "2026-12-13",
            "vendor_batch_id": "20261213T050000",
        },
    )
    monkeypatch.setattr(pipelines, "_published", published, raising=False)
    return order, monkeypatch


def test_parity_runs_on_the_candidate_before_the_swap(wired):
    order, monkeypatch = wired
    seen = {}

    def fake_parity(ms, sf, run_id, schema):
        seen["schema"] = schema
        order.append("parity")
        return []

    monkeypatch.setattr(pipelines.parity, "run_parity", fake_parity)
    pipelines.step_build_and_publish("20261214T060000")
    assert seen["schema"] == "GOLD_STAGING"
    assert order.index("data_quality") < order.index("parity") < order.index("publish")


def test_a_full_build_records_its_inputs_before_the_gold_sql_and_gets_a_new_release_id(wired):
    order, monkeypatch = wired
    monkeypatch.setattr(pipelines.parity, "run_parity", lambda *a: [])
    release = pipelines.step_build_and_publish("20261214T060000")
    assert release != "20261214T060000"  # the release id names the publication, not the source batch
    assert order.index("resolve_inputs") < order.index("build:silver")
    assert order.index("write_inputs") < order.index("build:gold")
    assert pipelines._published["kind"] == "FULL" and pipelines._published["transformation_run_id"] == "run-1"


def test_a_restoration_rebuilds_recorded_inputs_without_parity(wired):
    order, monkeypatch = wired
    monkeypatch.setattr(pipelines.parity, "run_parity", lambda *a: pytest.fail("parity runs against current data"))
    release = pipelines.restore_release("20261213T061502")
    assert release != "20261213T061502"
    assert order.index("require_published") < order.index("recorded_inputs") < order.index("build:silver")
    assert "data_quality" in order and "publish" in order
    assert pipelines._published["kind"] == "RESTORE" and pipelines._published["restored_from"] == "20261213T061502"


def test_a_batch_is_never_re_extracted_under_an_earlier_id(tmp_path, monkeypatch):
    """Data architecture review DATA-001: no current data under a historical batch id."""
    monkeypatch.setattr(pipelines, "get_settings", lambda: type("S", (), {"data_dir": tmp_path})())
    monkeypatch.setattr(pipelines.extract, "extract_all", lambda *a: pytest.fail("must not extract"))
    with pytest.raises(pipelines.BatchNotAvailable, match="restore-release"):
        pipelines.legacy_migration("20261201T060000")


def test_an_extract_is_identified_by_the_moment_it_ran(monkeypatch):
    seen = {}
    monkeypatch.setattr(pipelines.extract, "extract_all", lambda b: seen.setdefault("id", b) and {"tables": {}})
    monkeypatch.setattr(pipelines, "new_batch_id", lambda: "20261215T080000")
    pipelines.step_extract()
    assert seen["id"] == "20261215T080000"


def test_parity_mismatch_stops_the_release(wired):
    order, monkeypatch = wired
    spec = parity.SPECS[0]
    mismatch = parity.ParityResult(spec, "row_count", Decimal(120), Decimal(119))
    monkeypatch.setattr(pipelines.parity, "run_parity", lambda *a: [mismatch])
    with pytest.raises(pipelines.ReconciliationFailed, match="release not published"):
        pipelines.step_build_and_publish("20261214T060000")
    assert "publish" not in order
