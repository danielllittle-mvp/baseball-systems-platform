"""GOLD is published as one atomic release (schema swap), recorded in a release history,
and can be rolled back only to the release that was live before.

Snowflake is replaced by tests/fake_gold.py, which models the two schema objects, their
grants, release records, lineage and history.  tests/test_transforms_snowflake.py runs the
same path on Snowflake.
"""

from __future__ import annotations

import re
from datetime import date, datetime

import pytest

from bbdp import release_inputs, transform
from tests.fake_gold import TABLES, FakeSnowflake, built_candidate, default_inputs

A, B, C = "20261213T060000", "20261214T060000", "20261215T060000"


def test_publish_swaps_a_complete_checked_release_in_one_operation():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B)
    assert conn.live_release() == B
    assert set(TABLES) <= set(conn.schemas["GOLD"].tables)
    swaps = [s for s in conn.statements if s.startswith("ALTER SCHEMA")]
    assert swaps == ["ALTER SCHEMA GOLD_STAGING SWAP WITH GOLD"]  # one switch, no per-table replacement
    assert not any(re.match(r"CREATE OR REPLACE TABLE GOLD\.", s) for s in conn.statements)
    # read access is granted to the candidate before the swap; the replaced release is then locked
    grant = conn.statements.index("GRANT SELECT ON TABLE GOLD_STAGING.TEAM_SEASON_SUMMARY TO ROLE BASEBALL_APP_READER")
    assert grant < conn.statements.index(swaps[0])
    assert conn.readable("GOLD") >= set(TABLES) and conn.readable("GOLD_STAGING") == set()
    assert conn.schemas["GOLD_STAGING"].tables["RELEASE"] == A  # previous release kept for rollback


def test_publication_is_recorded_in_the_release_history():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B, transformation_run_id="run-7")
    entry = conn.history[B]
    assert entry["status"] == "PUBLISHED" and entry["previous"] == A and entry["published_at"] is not None
    # the release id names the publication; the source batch and the build run are recorded separately
    assert entry["batch"] == "20261214T050000" and entry["run_id"] == "run-7" and entry["restored_from"] is None
    assert conn.history[A]["status"] == "SUPERSEDED"
    assert len(conn.ops_inputs[B]) == len(default_inputs())  # exact inputs kept outside the GOLD schemas


def test_incomplete_candidate_is_never_published():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    del conn.schemas["GOLD_STAGING"].tables[TABLES[-1]]
    with pytest.raises(transform.ReleaseError, match="Missing"):
        transform.publish_release(conn, B)
    assert conn.live_release() == A
    assert not any(s.startswith("ALTER SCHEMA") for s in conn.statements)


@pytest.mark.parametrize("failing", ["CREATE OR REPLACE TABLE GOLD_STAGING.RELEASE AS", "GRANT SELECT", "ALTER SCHEMA"])
def test_any_failure_before_or_during_the_swap_leaves_gold_unchanged(failing):
    conn = FakeSnowflake(fail_on=failing)
    built_candidate(conn, A)
    before = dict(conn.schemas["GOLD"].tables)
    with pytest.raises(RuntimeError):
        transform.publish_release(conn, B)
    assert conn.schemas["GOLD"].tables == before


# ---------------------------------------------------------------- DA-001: rollback after a failed publication
def test_rollback_after_a_failed_swap_never_promotes_the_failed_release():
    """Design review DA-001: A live, candidate B prepared, swap fails, administrator rolls back."""
    conn = FakeSnowflake(fail_on="ALTER SCHEMA")
    built_candidate(conn, A)
    with pytest.raises(RuntimeError):
        transform.publish_release(conn, B)
    assert conn.live_release() == A and conn.schemas["GOLD_STAGING"].tables["RELEASE"] == B
    assert conn.history[B]["status"] == "FAILED"
    conn.fail_on = None
    with pytest.raises(transform.ReleaseError, match=r"holds release 20261214T060000 \(status FAILED\)"):
        transform.rollback_release(conn)
    assert conn.live_release() == A  # the failed release stays unpublished


def test_a_failed_publication_is_retried_under_a_new_release_id():
    conn = FakeSnowflake(fail_on="ALTER SCHEMA")
    built_candidate(conn, A)
    with pytest.raises(RuntimeError):
        transform.publish_release(conn, B)
    conn.fail_on = None
    with pytest.raises(transform.ReleaseError, match="already been used"):
        transform.publish_release(conn, B)  # a release id names one publication attempt
    transform.publish_release(conn, C)
    assert conn.live_release() == C and conn.history[B]["status"] == "FAILED"


def test_a_release_id_is_never_reused():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B)
    built_candidate(conn, B)
    conn.history[B]["status"] = "PUBLISHED"
    with pytest.raises(transform.ReleaseError, match="already been used"):
        transform.publish_release(conn, A)


def test_rollback_restores_the_previous_release():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B)
    assert transform.rollback_release(conn) == A and conn.live_release() == A
    assert conn.readable("GOLD") >= set(TABLES) and conn.readable("GOLD_STAGING") == set()
    assert conn.history[B]["status"] == "ROLLED_BACK" and conn.history[A]["status"] == "PUBLISHED"


def test_a_rolled_back_release_cannot_be_rolled_forward_again():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B)
    transform.rollback_release(conn)
    with pytest.raises(transform.ReleaseError, match="rollback refused"):
        transform.rollback_release(conn)  # GOLD_STAGING now holds B, which was withdrawn
    assert conn.live_release() == A


def test_rollback_is_refused_once_a_newer_build_has_started():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B)
    transform.begin_candidate(conn)  # the next build begins overwriting GOLD_STAGING
    with pytest.raises(transform.ReleaseError, match="does not hold a complete previous release"):
        transform.rollback_release(conn)
    assert conn.live_release() == B


def test_rollback_is_refused_when_the_live_release_has_no_recorded_predecessor():
    conn = FakeSnowflake()
    conn.publish_state("GOLD", B, history=False)  # published before release history existed
    conn.publish_state("GOLD_STAGING", A, history=False)
    with pytest.raises(transform.ReleaseError, match="rollback refused"):
        transform.rollback_release(conn)
    assert conn.history[B]["kind"] == "UNKNOWN"  # recorded as found, with no known predecessor


# ---------------------------------------------------------------- DA-002: failure-aware permission cleanup
@pytest.mark.parametrize("failing", ["GRANT SELECT ON TABLE GOLD_STAGING.TEAM_ROSTERS", "ALTER SCHEMA"])
def test_a_failure_before_the_swap_leaves_staging_unreadable(failing):
    conn = FakeSnowflake(fail_on=failing)
    built_candidate(conn, A)
    with pytest.raises(RuntimeError):
        transform.publish_release(conn, B)
    assert conn.live_release() == A
    assert conn.readable("GOLD") >= set(TABLES)
    assert conn.readable("GOLD_STAGING") == set()  # the grants made to the candidate were revoked


def test_an_ambiguous_failure_after_the_swap_is_confirmed_and_staging_locked():
    conn = FakeSnowflake(fail_after="ALTER SCHEMA")  # the swap took effect, then the connection dropped
    built_candidate(conn, A)
    transform.publish_release(conn, B)  # the outcome is established from GOLD.RELEASE, not assumed
    assert conn.live_release() == B and conn.history[B]["status"] == "PUBLISHED"
    assert conn.readable("GOLD_STAGING") == set()  # the replaced release is not readable
    conn.fail_after = None
    assert transform.rollback_release(conn) == A


def test_a_failed_revoke_after_a_successful_swap_is_reported_and_settled_later():
    conn = FakeSnowflake(fail_once_swapped="REVOKE SELECT")
    built_candidate(conn, A)
    with pytest.raises(RuntimeError, match="simulated failure: REVOKE"):
        transform.publish_release(conn, B)
    assert conn.live_release() == B and conn.history[B]["status"] == "PUBLISHED"
    assert "follow-up step failed" in conn.history[B]["detail"]
    conn.fail_once_swapped = None
    state = transform.reconcile_release_state(conn)  # python -m bbdp.pipelines release-status
    assert state["live"] == B and conn.readable("GOLD_STAGING") == set()


def test_a_release_left_prepared_by_a_crash_is_settled_from_what_gold_serves():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B)
    conn.history[B]["status"] = "PREPARED"  # e.g. the process died right after the swap
    conn.history["20261214T070000"] = {"previous": B, "status": "PREPARED", "published_at": None, "kind": "FULL"}
    transform.reconcile_release_state(conn)
    assert conn.history[B]["status"] == "PUBLISHED"
    assert conn.history["20261214T070000"]["status"] == "FAILED"


def test_staging_lock_is_verified_with_show_grants():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B)
    assert any(s.startswith("SHOW GRANTS ON TABLE GOLD_STAGING.") for s in conn.statements)


# ---------------------------------------------------------------- partial refreshes and lineage (DA-005)
def test_tables_no_longer_built_are_dropped_from_the_candidate():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    conn.schemas["GOLD_STAGING"].tables["RETIRED_REPORT"] = "old"
    transform.publish_release(conn, B)
    assert "RETIRED_REPORT" not in conn.schemas["GOLD"].tables


def test_partial_refresh_starts_from_a_clone_of_the_live_release():
    conn = FakeSnowflake()
    conn.publish_state("GOLD", B)
    transform.candidate_from_published(conn)
    assert "RELEASE" not in conn.schemas["GOLD_STAGING"].tables
    assert all(conn.schemas["GOLD_STAGING"].tables[t] == B for t in TABLES)
    conn.schemas["GOLD_STAGING"].tables["CURRENT_ROSTERS"] = "built"
    publish_rosters(conn, "20261214T133000")
    assert conn.live_release() == "20261214T133000"
    assert conn.history["20261214T133000"]["batch"] == "20261214T130000"  # the roster batch it was built from


def test_partial_refresh_requires_a_published_release():
    conn = FakeSnowflake()
    with pytest.raises(transform.ReleaseError, match="run a full build"):
        transform.candidate_from_published(conn)


def publish_rosters(conn, release_id, rosters=None):
    if rosters is not None:
        release_inputs.replace_candidate_source(conn, "MLB_ROSTERS", rosters)
    transform.publish_release(
        conn,
        release_id,
        kind="ROSTERS",
        rebuilt_sources=transform.ROSTER_REFRESH,
        rebuilt_tables=transform.ROSTER_TABLES,
    )


COL = {c: i for i, c in enumerate(transform.FRESHNESS_COLUMNS)}


def _lineage(conn) -> dict[tuple[str, str], dict]:
    rows = conn.schemas["GOLD"].freshness
    return {(r[0], r[1]): dict(zip(transform.FRESHNESS_COLUMNS, r, strict=True)) for r in rows}


def test_full_build_lineage_names_every_source_of_every_table():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B)
    rows = _lineage(conn)
    expected = {(f"GOLD.{t}", s) for t in transform.TABLE_SOURCES for s, _, _ in transform.lineage_entries(t)}
    assert set(rows) == expected
    legacy = rows[("GOLD.PLAYER_SEASON_BATTING", "LEGACY_DB")]
    assert legacy["SOURCE_BATCH_ID"] == "20261214T050000" and str(legacy["SOURCE_EFFECTIVE_DATE"]) == "2026-12-14"
    assert legacy["RELEASE_ID"] == B and legacy["LINEAGE"] == "DIRECT"
    assert rows[("GOLD.DIM_PLAYER", "VENDOR_REGISTER")]["SOURCE_BATCH_ID"] == "20261213T050000"
    assert rows[("GOLD.CURRENT_ROSTERS", "MLB_ROSTERS")]["SOURCE_BATCH_ID"] == "20261214T130000"


def test_derived_tables_name_their_upstream_dependencies():
    """Data architecture review DATA-007: current rosters depend on player identity and franchises."""
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B)
    rows = _lineage(conn)
    legacy = rows[("GOLD.CURRENT_ROSTERS", "LEGACY_DB")]
    assert legacy["LINEAGE"] == "UPSTREAM"
    assert set(legacy["VIA"].split(", ")) == {"GOLD.DIM_PLAYER", "GOLD.FRANCHISES", "GOLD.TEAM_SEASON_SUMMARY"}
    assert rows[("GOLD.CURRENT_ROSTERS", "VENDOR_REGISTER")]["VIA"] == "GOLD.DIM_PLAYER"
    assert rows[("GOLD.CURRENT_ROSTERS", "CLUB_REFERENCE")]["LINEAGE"] == "UPSTREAM"
    assert rows[("GOLD.PLAYER_CAREER_BATTING", "LEGACY_DB")]["VIA"] == "GOLD.PLAYER_SEASON_BATTING"


def test_roster_refresh_keeps_the_lineage_of_tables_it_did_not_rebuild():
    """Design review DA-005: republished is not refreshed."""
    conn = FakeSnowflake()
    conn.publish_state("GOLD", B, inputs=default_inputs("20261201T050000", roster_date=date(2026, 12, 1)))
    transform.candidate_from_published(conn)
    conn.schemas["GOLD_STAGING"].tables["CURRENT_ROSTERS"] = "built"
    roster_release = "20261214T133000"
    publish_rosters(conn, roster_release, rosters=[i for i in default_inputs() if i.source == "MLB_ROSTERS"])
    rows = _lineage(conn)
    batting = rows[("GOLD.PLAYER_SEASON_BATTING", "LEGACY_DB")]
    assert batting["SOURCE_BATCH_ID"] == "20261201T050000" and str(batting["SOURCE_EFFECTIVE_DATE"]) == "2026-12-01"
    assert batting["RELEASE_ID"] == roster_release  # republished by the roster release
    rosters = rows[("GOLD.CURRENT_ROSTERS", "MLB_ROSTERS")]
    assert str(rosters["SOURCE_EFFECTIVE_DATE"]) == "2026-12-14"
    assert rows[("GOLD.DIM_PLAYER", "LEGACY_DB")]["SOURCE_BATCH_ID"] == "20261201T050000"
    assert rows[("GOLD.DIM_PLAYER", "MLB_ROSTERS")]["SOURCE_BATCH_ID"] == "20261214T130000"


def test_mixed_date_rosters_are_described_not_averaged():
    """Data architecture review DATA-006: four clubs, three dates, one club missing."""

    def club(team, day):
        return release_inputs.ReleaseInput(
            "MLB_ROSTERS",
            f"{team}/40Man",
            team,
            "40Man",
            f"202612{day}T130000",
            date(2026, 12, day),
            datetime(2026, 12, day, 13, 0),
        )

    rosters = [
        club(110, 14),
        club(136, 14),
        club(111, 13),
        club(145, 12),
        release_inputs.ReleaseInput("MLB_ROSTERS", "147/40Man", 147, "40Man", status="MISSING"),
    ]
    conn = FakeSnowflake()
    built_candidate(conn, A, inputs=[i for i in default_inputs() if i.source != "MLB_ROSTERS"] + rosters)
    transform.publish_release(conn, B)
    r = _lineage(conn)[("GOLD.CURRENT_ROSTERS", "MLB_ROSTERS")]
    assert (str(r["SOURCE_EFFECTIVE_DATE_MIN"]), str(r["SOURCE_EFFECTIVE_DATE"])) == ("2026-12-12", "2026-12-14")
    assert (r["EXPECTED_INPUTS"], r["RECEIVED_INPUTS"], r["OUTSTANDING_INPUTS"]) == (5, 4, 1)
    assert r["COMPLETION_STATUS"] == "PARTIAL"
    assert r["SOURCE_BATCH_IDS"] == "20261212T130000,20261213T130000,20261214T130000"


# ---------------------------------------------------------------- restoration (DATA-001)
def test_a_past_release_is_restored_as_a_new_release_with_its_original_lineage():
    """Data architecture review DATA-001: publish A, publish B, restore A."""
    conn = FakeSnowflake()
    built_candidate(conn, "20261212T060000", inputs=default_inputs("20261213T050000"))
    transform.publish_release(conn, A)
    built_candidate(conn, A, inputs=default_inputs("20261214T050000"))
    conn.schemas["GOLD"].tables["RELEASE"] = A
    transform.publish_release(conn, B)
    assert conn.live_release() == B

    recorded = conn.ops_inputs[A]
    for r in recorded:  # BRONZE is append-only by batch, so A's inputs are still there
        i = release_inputs._from_row(r)
        if i.source == "LEGACY_DB":
            conn.bronze_batches.add((i.batch_id,))
        elif i.source == "VENDOR_REGISTER":
            conn.bronze_batches.add((i.effective_date, i.batch_id))
        elif i.source == "MLB_ROSTERS":
            conn.bronze_batches.add((i.team_id, i.roster_type, i.effective_date, i.batch_id))
    transform.require_published(conn, A)
    inputs = release_inputs.for_restoration(conn.cursor(), A)
    transform.begin_candidate(conn)
    release_inputs.write_candidate(conn, inputs)
    for t in TABLES:
        conn.schemas["GOLD_STAGING"].tables[t] = "built"
    transform.publish_release(conn, C, kind="RESTORE", restored_from=A)

    assert conn.live_release() == C  # a new publication, not a reuse of A's id
    assert conn.history[C]["restored_from"] == A and conn.history[C]["kind"] == "RESTORE"
    assert conn.history[C]["batch"] == "20261213T050000"  # A's legacy batch
    assert _lineage(conn)[("GOLD.TEAM_ROSTERS", "LEGACY_DB")]["SOURCE_BATCH_ID"] == "20261213T050000"


def test_restoration_is_refused_when_an_input_is_no_longer_in_bronze():
    conn = FakeSnowflake()
    built_candidate(conn, "20261212T060000")
    transform.publish_release(conn, A)
    with pytest.raises(transform.ReleaseError, match="cannot be rebuilt exactly.*no longer in BRONZE"):
        release_inputs.for_restoration(conn.cursor(), A)


def test_a_release_that_was_never_published_cannot_be_restored():
    conn = FakeSnowflake(fail_on="ALTER SCHEMA")
    built_candidate(conn, A)
    with pytest.raises(RuntimeError):
        transform.publish_release(conn, B)
    with pytest.raises(transform.ReleaseError, match="never published successfully"):
        transform.require_published(conn, B)


def test_table_sources_cover_exactly_the_gold_tables():
    assert set(transform.TABLE_SOURCES) == set(transform.gold_tables())


def test_scouting_is_granted_only_to_the_scouting_role():
    conn = FakeSnowflake()
    built_candidate(conn, A)
    transform.publish_release(conn, B)
    grants = conn.schemas["GOLD"].grants
    assert grants["SCOUTING_LATEST"] == {"BASEBALL_SCOUTING_READER"}
    assert grants["PLAYER_SEASON_BATTING"] == {"BASEBALL_APP_READER"}
    assert grants["RELEASE"] == {"BASEBALL_APP_READER"}
    assert all(roles == {"BASEBALL_APP_READER"} for table, roles in grants.items() if table != "SCOUTING_LATEST")
