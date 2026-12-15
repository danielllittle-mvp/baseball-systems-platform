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

    def __init__(self, values: dict[str, list], log: list[str]):
        self.values, self.log, self._row = values, log, None

    def execute(self, sql, params=None):
        self.log.append(sql if params is None else f"{sql} {params}")
        if m := re.search(r"FROM (\S+)$", sql):
            self._row = self.values.get(m.group(1))
        return self

    def fetchone(self):
        return self._row


class FakeConn:
    def __init__(self, values, log):
        self._cursor = FakeCursor(values, log)

    def cursor(self):
        return self._cursor


def legacy_values(spec):
    return [Decimal(10)] * len(spec.metrics)


def connections(snowflake_overrides: dict[tuple[str, str], Decimal] | None = None, schema="GOLD_STAGING"):
    log: list[str] = []
    ms = {spec.legacy_report: legacy_values(spec) for spec in parity.SPECS}
    sf = {}
    for spec in parity.SPECS:
        row = legacy_values(spec)
        for i, metric in enumerate(spec.metrics):
            if snowflake_overrides and (spec.legacy_report, metric) in snowflake_overrides:
                row[i] = snowflake_overrides[(spec.legacy_report, metric)]
        sf[spec.gold_table.replace("GOLD.", f"{schema}.")] = row
    return FakeConn(ms, log), FakeConn(sf, log), log


def test_parity_reads_the_candidate_and_records_every_metric():
    ms, sf, log = connections()
    results = parity.run_parity(ms, sf, "run-1", "GOLD_STAGING")
    assert all(r.status == "MATCH" for r in results)
    selects = [s for s in log if s.startswith("SELECT") and "FROM GOLD" in s]
    assert selects and all("FROM GOLD_STAGING." in s for s in selects)
    inserts = [s for s in log if s.startswith("INSERT INTO OPS.PARITY_RESULTS")]
    assert len(inserts) == sum(len(s.metrics) for s in parity.SPECS)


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

    @contextlib.contextmanager
    def fake_conn(*_a, **_k):
        yield object()

    @contextlib.contextmanager
    def fake_run(*_a, **_k):
        yield FakeRun(order)

    monkeypatch.setattr(pipelines, "snowflake", fake_conn)
    monkeypatch.setattr(pipelines, "mssql", fake_conn)
    monkeypatch.setattr(pipelines, "pipeline_run", fake_run)
    monkeypatch.setattr(pipelines, "_check_candidate", lambda *a: order.append("data_quality"))
    monkeypatch.setattr(pipelines.transform, "run_layer", lambda *a, **k: order.append(f"build:{a[1]}") or 1)
    monkeypatch.setattr(pipelines.transform, "begin_candidate", lambda *a: order.append("begin_candidate"))
    monkeypatch.setattr(pipelines.transform, "publish_release", lambda *a: order.append("publish") or ["X"])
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


def test_parity_mismatch_stops_the_release(wired):
    order, monkeypatch = wired
    spec = parity.SPECS[0]
    mismatch = parity.ParityResult(spec, "row_count", Decimal(120), Decimal(119))
    monkeypatch.setattr(pipelines.parity, "run_parity", lambda *a: [mismatch])
    with pytest.raises(pipelines.ReconciliationFailed, match="release not published"):
        pipelines.step_build_and_publish("20261214T060000")
    assert "publish" not in order
