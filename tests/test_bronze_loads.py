"""Bronze loads are idempotent and atomic, vendor replacements never lose the accepted
feed, and a late feed raises one operational alert.  Snowflake is replaced by a fake
that models a table's rows per batch (or feed date) and explicit transactions."""

from __future__ import annotations

import contextlib
from datetime import date

import pytest

from bbdp import load_bronze, pipelines, vendor_feed
from bbdp.catalog import TABLES

BATTING = next(t for t in TABLES if t.bronze_name == "lahman_batting")
BATCH = "20261214T060000"
FEED_DATE = date(2026, 12, 14)


class FakeSnowflake:
    """Rows per key (_BATCH_ID or _FEED_DATE) for one bronze table, with BEGIN/COMMIT/ROLLBACK."""

    def __init__(self, copy_rows: int, fail_copy: bool = False):
        self.rows: dict[str, int] = {}
        self.copy_rows, self.fail_copy = copy_rows, fail_copy
        self.statements: list[str] = []
        self._snapshot: dict[str, int] | None = None
        self._key: str | None = None
        self._result: list[tuple] = []

    def cursor(self):
        return self

    def execute(self, sql, params=None):
        self.statements.append(sql.split()[0])
        if sql == "BEGIN TRANSACTION":
            self._snapshot = dict(self.rows)
        elif sql == "COMMIT":
            self._snapshot = None
        elif sql == "ROLLBACK":
            self.rows, self._snapshot = self._snapshot, None
        elif sql.startswith("DELETE"):
            self._key = params[0]
            self.rows[self._key] = 0
        elif sql.startswith("COPY INTO"):
            if self.fail_copy:
                raise RuntimeError("COPY failed: file format error")
            self.rows[self._key] = self.rows.get(self._key, 0) + self.copy_rows
            self._result = [("file.csv.gz", "LOADED", self.copy_rows, self.copy_rows)]
        return self

    def fetchall(self):
        return self._result


@pytest.fixture()
def extract(tmp_path):
    path = tmp_path / "lahman_batting.csv.gz"
    path.write_bytes(b"")
    return path


def test_repeated_batch_execution_never_duplicates_rows(extract):
    conn = FakeSnowflake(copy_rows=500)
    load_bronze.load_table(conn, BATTING, extract, BATCH, expected_rows=500)
    load_bronze.load_table(conn, BATTING, extract, BATCH, expected_rows=500)  # the same batch, re-run
    assert conn.rows[BATCH] == 500


def test_a_failed_reload_keeps_the_previous_rows(extract):
    conn = FakeSnowflake(copy_rows=500)
    load_bronze.load_table(conn, BATTING, extract, BATCH, expected_rows=500)
    conn.fail_copy = True
    with pytest.raises(RuntimeError, match="COPY failed"):
        load_bronze.load_table(conn, BATTING, extract, BATCH, expected_rows=500)
    assert conn.rows[BATCH] == 500
    assert conn.statements[-1] == "ROLLBACK"


def test_a_short_load_is_rolled_back(extract):
    conn = FakeSnowflake(copy_rows=500)
    load_bronze.load_table(conn, BATTING, extract, BATCH, expected_rows=500)
    conn.copy_rows = 480  # COPY silently loaded fewer rows than were extracted
    with pytest.raises(RuntimeError, match="extracted 500 rows but COPY loaded 480"):
        load_bronze.load_table(conn, BATTING, extract, BATCH, expected_rows=500)
    assert conn.rows[BATCH] == 500


def test_a_failed_vendor_replacement_keeps_the_accepted_feed(tmp_path):
    feed = tmp_path / "people.csv"
    feed.write_text("")
    conn = FakeSnowflake(copy_rows=138_808)
    vendor_feed.load_feed(conn, feed, FEED_DATE, BATCH, expected_rows=138_808)  # accepted earlier today
    conn.fail_copy = True  # the vendor resends a file for the same date, and its load fails
    with pytest.raises(RuntimeError):
        vendor_feed.load_feed(conn, feed, FEED_DATE, "20261214T090000", expected_rows=138_900)
    assert conn.rows[FEED_DATE.isoformat()] == 138_808
    conn.fail_copy, conn.copy_rows = False, 100  # or it loads far fewer rows than validated
    with pytest.raises(RuntimeError, match="Validated"):
        vendor_feed.load_feed(conn, feed, FEED_DATE, "20261214T100000", expected_rows=138_900)
    assert conn.rows[FEED_DATE.isoformat()] == 138_808


def test_a_late_vendor_feed_is_recorded_and_alerted_once(monkeypatch):
    recorded, alerts = [], []

    @contextlib.contextmanager
    def fake_snowflake(**_kwargs):
        yield object()

    monkeypatch.setattr(pipelines, "snowflake", fake_snowflake)
    monkeypatch.setattr(pipelines.vendor_feed, "record_arrival", lambda *a: recorded.append(a))
    monkeypatch.setattr(pipelines, "alert", lambda title, detail: alerts.append(title))
    pipelines.record_feed_late(FEED_DATE)
    assert [(r[1], r[4]) for r in recorded] == [(FEED_DATE, "LATE")]
    assert alerts == [f"Vendor feed late: {vendor_feed.FEED} {FEED_DATE}"]
