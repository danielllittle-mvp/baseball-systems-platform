"""Release inputs, the lineage dependency catalog, the record policy, and roster loads.

Data architecture review: DATA-002 (roster completeness), DATA-004 (unknown is not zero),
DATA-005 (transactional roster loads), DATA-006 (exact inputs), DATA-007 (dependencies),
DATA-008 (duplicates and conflicts).
"""

from __future__ import annotations

import re
from datetime import date, datetime

import pytest

from bbdp import dq, mlb_api, record_policy, release_inputs, transform
from bbdp.catalog import TABLES
from bbdp.connections import split_statements

SILVER = transform.TRANSFORM_DIR / "silver"


# ---------------------------------------------------------------- DATA-007: dependency catalog
def test_dependency_catalog_matches_the_gold_sql():
    """Every GOLD table a CREATE statement reads is declared as an upstream dependency, and vice versa."""
    found: dict[str, set[str]] = {}
    for path in transform.sql_files("gold"):
        for statement in split_statements(path.read_text()):
            m = transform.CREATED_TABLE_RE.search(statement)
            if not m:
                continue  # UPDATE statements fill DIM_PLAYER's current team: a direct roster source
            table = m.group(1).upper()
            refs = {r.upper() for r in re.findall(r"\{\{gold\}\}\.(\w+)", statement)}
            found[table] = refs - {table} - set(transform.RELEASE_TABLES)
    assert found == {t: set(deps) for t, deps in transform.TABLE_DEPENDENCIES.items()}


def test_every_table_has_lineage():
    assert all(transform.lineage_entries(t) for t in transform.TABLE_SOURCES)
    kinds = {kind for t in transform.TABLE_SOURCES for _, kind, _ in transform.lineage_entries(t)}
    assert kinds == {"DIRECT", "UPSTREAM"}


# ---------------------------------------------------------------- DATA-006: explicit inputs in the SQL
def test_rendering_requires_every_named_input():
    sql = "SELECT * FROM X WHERE D = '{{vendor_feed_date}}' AND B = '{{batch_id}}' AND S = '{{gold}}'"
    out = transform.render(sql, "20261214T050000", "GOLD_STAGING", {"vendor_feed_date": "2026-12-13"})
    assert out == "SELECT * FROM X WHERE D = '2026-12-13' AND B = '20261214T050000' AND S = 'GOLD_STAGING'"
    with pytest.raises(ValueError, match="No value for"):
        transform.render(sql, "20261214T050000", "GOLD_STAGING")
    with pytest.raises(ValueError, match="Invalid value"):
        transform.render(sql, "20261214T050000", "GOLD_STAGING", {"vendor_feed_date": "x'; DROP TABLE y"})


def test_roster_and_vendor_sql_read_the_recorded_inputs_not_the_newest_data():
    rosters = (transform.TRANSFORM_DIR / "gold" / "040_current_rosters.sql").read_text()
    assert "{{gold}}.RELEASE_INPUTS AS i" in rosters and "ORDER BY ROSTER_DATE DESC, _LOADED_AT DESC" not in rosters
    register = (SILVER / "040_player_id_xref.sql").read_text()
    assert "{{vendor_feed_date}}" in register and "SELECT MAX(_FEED_DATE)" not in register


class RosterCursor:
    def __init__(self, rows):
        self.rows, self.sql = rows, []

    def execute(self, sql, params=None):
        self.sql.append((sql, params))
        return self

    def fetchall(self):
        return self.rows


def test_roster_inputs_record_every_expected_club_including_missing_ones():
    cur = RosterCursor(
        [
            (136, "40Man", date(2026, 12, 14), "20261214T130000", datetime(2026, 12, 14, 13)),
            (999, "40Man", date(2026, 12, 14), "20261214T130000", datetime(2026, 12, 14, 13)),  # not expected
        ]
    )
    expectation = release_inputs.RosterExpectation((136, 110), ("40Man",))
    inputs = {i.input_key: i for i in release_inputs.roster_inputs(cur, date(2026, 12, 14), expectation)}
    assert inputs["136/40Man"].status == "RECEIVED" and inputs["136/40Man"].expected
    assert inputs["110/40Man"].status == "MISSING" and inputs["110/40Man"].batch_id is None
    assert not inputs["999/40Man"].expected
    assert cur.sql[0][1] == ("2026-12-14",)  # snapshots on or before the release's as-of date


@pytest.mark.parametrize(
    ("teams", "expected"),
    [(None, release_inputs.ALL_MLB_TEAM_IDS), ("none", ()), ("136, 110", (136, 110))],
)
def test_roster_expectation_comes_from_configuration(monkeypatch, teams, expected):
    if teams is None:
        monkeypatch.delenv("ROSTER_EXPECTED_TEAM_IDS", raising=False)
    else:
        monkeypatch.setenv("ROSTER_EXPECTED_TEAM_IDS", teams)
    assert release_inputs.RosterExpectation.from_environment().team_ids == expected


# ---------------------------------------------------------------- DATA-002 / DATA-003: completeness checks
def test_completeness_is_checked_not_only_integrity():
    checks = {c.name: c for c in dq.load_checks()}
    for name in (
        "gold_current_rosters_not_empty",
        "gold_rosters_every_expected_club_supplied",
        "gold_rosters_no_duplicate_membership",
        "gold_hr_leaders_match_expected",
        "gold_core_tables_not_empty",
    ):
        assert checks[name].severity == "ERROR", name
    for name in ("gold_rosters_volume_change", "gold_rosters_stale", "gold_rosters_unresolved_players"):
        assert checks[name].severity == "WARN", name
    roster_gate = {c.name for c in dq.load_checks(release_kind="ROSTERS")}
    assert {"gold_current_rosters_not_empty", "gold_rosters_every_expected_club_supplied"} <= roster_gate
    leaderboard = checks["gold_hr_leaders_match_expected"].sql
    assert "FULL OUTER JOIN" in leaderboard and "e.PLAYER_ID IS NULL OR a.PLAYER_ID IS NULL" in leaderboard


# ---------------------------------------------------------------- DATA-004: unknown is not zero
def test_silver_never_turns_unknown_statistics_into_zero():
    for path in transform.sql_files("silver"):
        assert not re.search(r"COALESCE\(TRY_CAST\([^)]*\),\s*0\)", path.read_text()), path.name


def test_numeric_conversion_is_checked_for_every_numeric_column():
    generated = {c["name"]: c for c in record_policy.numeric_checks()}
    for table in TABLES:
        numeric = [c.upper() for c, t in table.columns if t.upper().startswith(("INT", "DECIMAL"))]
        if not numeric:
            continue  # e.g. franchises: text only
        check = generated[f"bronze_numeric_values_{table.bronze_name}"]
        assert all(f"({c} IS NOT NULL AND TRY_CAST({c} AS NUMBER(38, 3)) IS NULL)" in check["sql"] for c in numeric)
    assert set(generated) <= {c.name for c in dq.load_checks()}


# ---------------------------------------------------------------- DATA-008: duplicates and conflicts
def test_every_legacy_table_goes_through_the_record_policy():
    statements = record_policy.statements()
    assert statements[0].startswith(f"CREATE OR REPLACE TABLE {record_policy.EXCEPTIONS_TABLE}")
    for table in TABLES:
        stg = record_policy.staging_table(table)
        create = next(s for s in statements if s.startswith(f"CREATE OR REPLACE TRANSIENT TABLE {stg} "))
        assert "MIN(_ROW_HASH) OVER" in create and "MAX(_ROW_HASH) OVER" in create  # conflicts excluded
        assert "WHERE NOT _INVALID_KEY" in create
        for col in table.column_names:
            assert col.upper() in create  # every business column takes part in the comparison


def test_silver_reads_policy_staging_tables_not_last_row_wins():
    sql = "".join(p.read_text() for p in transform.sql_files("silver"))
    for table in TABLES:
        assert f"FROM BRONZE.{table.bronze_name.upper()}\n" not in sql
    assert "ORDER BY _SOURCE_ROW DESC) = 1;" not in sql.replace(
        "QUALIFY ROW_NUMBER() OVER (PARTITION BY KEY_PERSON ORDER BY _SOURCE_ROW DESC) = 1;", ""
    )


def test_conflicts_and_invalid_keys_block_the_release():
    checks = {c.name: c for c in dq.load_checks()}
    assert checks["silver_conflicting_records"].severity == "ERROR"
    assert checks["silver_invalid_natural_keys"].severity == "ERROR"
    assert checks["silver_exact_duplicate_volume"].severity == "WARN"
    assert checks["vendor_register_conflicting_records"].severity == "ERROR"


# ---------------------------------------------------------------- DATA-005: transactional roster loads
class RosterTable:
    """BRONZE.MLB_ROSTER_RAW for one club and date, with BEGIN/COMMIT/ROLLBACK."""

    def __init__(self, fail_insert=False):
        self.rows, self.fail_insert, self._snapshot, self.rowcount = ["previous snapshot"], fail_insert, None, 0

    def cursor(self):
        return self

    def execute(self, sql, params=None):
        if sql == "BEGIN TRANSACTION":
            self._snapshot = list(self.rows)
        elif sql == "COMMIT":
            self._snapshot = None
        elif sql == "ROLLBACK":
            self.rows = self._snapshot
        elif sql.startswith("DELETE"):
            self.rows = []
        elif sql.startswith("INSERT"):
            if self.fail_insert:
                raise RuntimeError("JSON parse error")
            self.rows.append("new snapshot")
            self.rowcount = 1
        return self


def test_a_failed_roster_reload_keeps_the_previous_snapshot():
    conn = RosterTable(fail_insert=True)
    with pytest.raises(RuntimeError, match="JSON parse"):
        mlb_api.load_payload(conn, {"roster": []}, 136, "40Man", date(2026, 12, 14), "20261214T130000", "f.json")
    assert conn.rows == ["previous snapshot"]


def test_a_roster_reload_replaces_the_snapshot():
    conn = RosterTable()
    mlb_api.load_payload(conn, {"roster": []}, 136, "40Man", date(2026, 12, 14), "20261214T130000", "f.json")
    assert conn.rows == ["new snapshot"]
