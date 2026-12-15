"""GOLD is published as one atomic release (schema swap) and can be rolled back.

Snowflake is replaced by a fake that models the two schemas, their tables, release
records, and grants, so the statement order and the failure behavior are tested
without credentials.  tests/test_transforms_snowflake.py runs the same path on Snowflake.
"""

from __future__ import annotations

import re

import pytest

from bbdp import transform

TABLES = transform.gold_tables()


class FakeSnowflake:
    def __init__(self, fail_on: str | None = None):
        self.schemas: dict[str, dict[str, str | None]] = {"GOLD": {}, "GOLD_STAGING": {}}  # table -> release id
        self.readable: dict[str, bool] = {"GOLD": True, "GOLD_STAGING": False}
        self.table_grants: dict[tuple[str, str], set[str]] = {}  # (schema, table) -> roles
        self.statements: list[str] = []
        self.fail_on = fail_on
        self._rows: list[tuple] = []

    # --- helpers for arranging state
    def publish_state(self, schema: str, release: str, tables=TABLES):
        self.schemas[schema] = {t: release for t in tables} | {"DATA_FRESHNESS": release, "RELEASE": release}

    def live_release(self):
        return self.schemas["GOLD"].get("RELEASE")

    # --- DB-API surface
    def cursor(self):
        return self

    def execute(self, sql: str, params=None):
        self.statements.append(sql)
        if self.fail_on and self.fail_on in sql:
            raise RuntimeError(f"simulated failure: {self.fail_on}")
        s = " ".join(sql.split())
        if s.startswith("SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES"):
            self._rows = [(t,) for t in self.schemas[params[0]]]
        elif m := re.match(r"SELECT RELEASE_ID FROM (\w+)\.RELEASE", s):
            self._rows = [(self.schemas[m.group(1)]["RELEASE"],)]
        elif m := re.match(r"DROP TABLE (?:IF EXISTS )?(\w+)\.(\w+)", s):
            self.schemas[m.group(1)].pop(m.group(2), None)
        elif m := re.match(r"CREATE OR REPLACE TABLE (\w+)\.(\w+) CLONE (\w+)\.(\w+)", s):
            self.schemas[m.group(1)][m.group(2)] = self.schemas[m.group(3)][m.group(4)]
        elif m := re.match(r"CREATE OR REPLACE TABLE (\w+)\.(DATA_FRESHNESS|RELEASE) AS SELECT.*?'(\d{8}T\d{6})'", s):
            self.schemas[m.group(1)][m.group(2)] = m.group(3)
        elif m := re.match(r"CREATE OR REPLACE TABLE (\w+)\.(\w+) AS", s):
            self.schemas[m.group(1)][m.group(2)] = "built"
        elif m := re.match(r"GRANT SELECT ON TABLE (\w+)\.(\w+) TO ROLE (\w+)", s):
            self.readable[m.group(1)] = True
            self.table_grants.setdefault((m.group(1), m.group(2)), set()).add(m.group(3))
        elif m := re.match(r"REVOKE SELECT ON ALL TABLES IN SCHEMA (\w+)", s):
            self.readable[m.group(1)] = False
        elif m := re.match(r"ALTER SCHEMA (\w+) SWAP WITH (\w+)", s):
            a, b = m.group(1), m.group(2)
            self.schemas[a], self.schemas[b] = self.schemas[b], self.schemas[a]
            self.readable[a], self.readable[b] = self.readable[b], self.readable[a]
        return self

    def fetchall(self):
        return self._rows

    def fetchone(self):
        return self._rows[0] if self._rows else None


def built_candidate(conn: FakeSnowflake, previous: str = "20261213T060000"):
    conn.publish_state("GOLD", previous)
    conn.readable["GOLD"] = True
    transform.begin_candidate(conn)
    for t in TABLES:
        conn.schemas["GOLD_STAGING"][t] = "built"


def test_publish_swaps_a_complete_checked_release_in_one_operation():
    conn = FakeSnowflake()
    built_candidate(conn)
    transform.publish_release(conn, "20261214T060000")
    assert conn.live_release() == "20261214T060000"
    assert set(TABLES) <= set(conn.schemas["GOLD"])
    swaps = [s for s in conn.statements if s.startswith("ALTER SCHEMA")]
    assert swaps == ["ALTER SCHEMA GOLD_STAGING SWAP WITH GOLD"]  # one switch, no per-table replacement
    assert not any(re.match(r"CREATE OR REPLACE TABLE GOLD\.", s) for s in conn.statements)
    # read access is granted to the candidate before the swap; the replaced release is then locked
    grant = conn.statements.index("GRANT SELECT ON TABLE GOLD_STAGING.TEAM_SEASON_SUMMARY TO ROLE BASEBALL_APP_READER")
    assert grant < conn.statements.index(swaps[0])
    assert conn.readable == {"GOLD": True, "GOLD_STAGING": False}
    assert conn.schemas["GOLD_STAGING"]["RELEASE"] == "20261213T060000"  # previous release kept


def test_incomplete_candidate_is_never_published():
    conn = FakeSnowflake()
    built_candidate(conn)
    del conn.schemas["GOLD_STAGING"][TABLES[-1]]
    with pytest.raises(transform.ReleaseError, match="Missing"):
        transform.publish_release(conn, "20261214T060000")
    assert conn.live_release() == "20261213T060000"
    assert not any(s.startswith("ALTER SCHEMA") for s in conn.statements)


@pytest.mark.parametrize("failing", ["CREATE OR REPLACE TABLE GOLD_STAGING.RELEASE", "GRANT SELECT", "ALTER SCHEMA"])
def test_any_failure_before_or_during_the_swap_leaves_gold_unchanged(failing):
    conn = FakeSnowflake(fail_on=failing)
    built_candidate(conn)
    before = dict(conn.schemas["GOLD"])
    with pytest.raises(RuntimeError):
        transform.publish_release(conn, "20261214T060000")
    assert conn.schemas["GOLD"] == before


def test_tables_no_longer_built_are_dropped_from_the_candidate():
    conn = FakeSnowflake()
    built_candidate(conn)
    conn.schemas["GOLD_STAGING"]["RETIRED_REPORT"] = "old"
    transform.publish_release(conn, "20261214T060000")
    assert "RETIRED_REPORT" not in conn.schemas["GOLD"]


def test_rollback_restores_the_previous_release():
    conn = FakeSnowflake()
    built_candidate(conn)
    transform.publish_release(conn, "20261214T060000")
    restored = transform.rollback_release(conn)
    assert restored == "20261213T060000" and conn.live_release() == "20261213T060000"
    assert conn.readable == {"GOLD": True, "GOLD_STAGING": False}


def test_rollback_is_refused_once_a_newer_build_has_started():
    conn = FakeSnowflake()
    built_candidate(conn)
    transform.publish_release(conn, "20261214T060000")
    transform.begin_candidate(conn)  # the next build begins overwriting GOLD_STAGING
    with pytest.raises(transform.ReleaseError, match="does not hold a complete previous release"):
        transform.rollback_release(conn)
    assert conn.live_release() == "20261214T060000"


def test_partial_refresh_starts_from_a_clone_of_the_live_release():
    conn = FakeSnowflake()
    conn.publish_state("GOLD", "20261214T060000")
    transform.candidate_from_published(conn)
    assert "RELEASE" not in conn.schemas["GOLD_STAGING"]
    assert all(conn.schemas["GOLD_STAGING"][t] == "20261214T060000" for t in TABLES)
    conn.schemas["GOLD_STAGING"]["CURRENT_ROSTERS"] = "built"
    transform.publish_release(conn, "20261214T133000")
    assert conn.live_release() == "20261214T133000"


def test_partial_refresh_requires_a_published_release():
    conn = FakeSnowflake()
    with pytest.raises(transform.ReleaseError, match="run a full build"):
        transform.candidate_from_published(conn)


def test_scouting_is_granted_only_to_the_scouting_role():
    conn = FakeSnowflake()
    built_candidate(conn)
    transform.publish_release(conn, "20261214T060000")
    grants = conn.table_grants
    assert grants[("GOLD_STAGING", "SCOUTING_LATEST")] == {"BASEBALL_SCOUTING_READER"}
    assert grants[("GOLD_STAGING", "PLAYER_SEASON_BATTING")] == {"BASEBALL_APP_READER"}
    assert grants[("GOLD_STAGING", "RELEASE")] == {"BASEBALL_APP_READER"}
    assert all(roles == {"BASEBALL_APP_READER"} for (_, table), roles in grants.items() if table != "SCOUTING_LATEST")
