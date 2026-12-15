"""End-to-end SQL tests on Snowflake: load, SILVER, GOLD, and data quality on fixture data.

The fixtures are real Lahman and Chadwick records for the 2022-2025 seasons.  Each run
creates a transient, uniquely named database, applies the versioned migrations, loads
BRONZE through the production PUT/COPY code, runs every SILVER and GOLD SQL file and
every data quality check, and drops the database afterward.

Opt in with BBDP_SNOWFLAKE_TESTS=1 and the usual SNOWFLAKE_* settings (CI uses
repository secrets).  Skipped otherwise, so the rest of the suite needs no credentials.
"""

from __future__ import annotations

import csv
import gzip
import os
import uuid
from datetime import date
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(
    os.environ.get("BBDP_SNOWFLAKE_TESTS") != "1", reason="set BBDP_SNOWFLAKE_TESTS=1 to run against Snowflake"
)

FIXTURES = Path(__file__).parent / "fixtures"
BATCH = "20261214T120000"
FEED_DATE = date(2026, 12, 14)
ENGINEER = {"role": "BASEBALL_ENGINEER", "warehouse": "BASEBALL_TRANSFORM_WH"}


def write_extracts(out_dir: Path) -> dict:
    """Write fixture tables in the same gzip CSV layout bbdp.extract produces from SQL Server."""
    from bbdp.catalog import TABLES

    manifest = {"batch_id": BATCH, "tables": {}}
    for table in TABLES:
        with (FIXTURES / "lahman" / table.csv_file).open(newline="", encoding="utf-8") as fh:
            rows = [[row.get(c, "") for c in table.column_names] for row in csv.DictReader(fh)]
        target = out_dir / f"{table.bronze_name}.csv.gz"
        with gzip.open(target, "wt", newline="", encoding="utf-8") as fh:
            writer = csv.writer(fh, quoting=csv.QUOTE_MINIMAL)
            writer.writerow(table.column_names)
            writer.writerows(rows)
        manifest["tables"][table.bronze_name] = {"file": target.name, "rows": len(rows)}
    return manifest


@pytest.fixture(scope="module")
def conn(tmp_path_factory):
    from bbdp import load_bronze, migrate, release_inputs, transform, vendor_feed
    from bbdp.connections import snowflake

    database = f"BASEBALL_OPS_CI_{uuid.uuid4().hex[:8].upper()}"
    with snowflake(**ENGINEER, database=None) as admin:
        admin.cursor().execute(f"CREATE TRANSIENT DATABASE {database} DATA_RETENTION_TIME_IN_DAYS = 0")
    try:
        migrate.apply_up(dry_run=False, database=database)
        extracts = tmp_path_factory.mktemp("extracts")
        manifest = write_extracts(extracts)
        with snowflake(**ENGINEER, database=database) as c:
            load_bronze.load_all(c, extracts, BATCH, manifest)
            vendor_feed.load_feed(c, FIXTURES / "chadwick" / "people.csv", FEED_DATE, BATCH)
            # The fixtures carry no MLB rosters: this release deliberately expects none.
            inputs = release_inputs.resolve_full(
                c.cursor(), BATCH, FEED_DATE, release_inputs.RosterExpectation(team_ids=())
            )
            variables = release_inputs.silver_variables(inputs)
            transform.run_layer(c, "silver", BATCH, variables=variables)
            transform.begin_candidate(c)
            release_inputs.write_candidate(c, inputs)
            transform.run_layer(c, "gold", BATCH, gold_schema="GOLD_STAGING", variables=variables)
            c.variables = variables
            yield c
    finally:
        with snowflake(**ENGINEER, database=None) as admin:
            admin.cursor().execute(f"DROP DATABASE IF EXISTS {database}")


def scalar(conn, sql, params=None):
    cur = conn.cursor()
    cur.execute(sql, params)
    return cur.fetchone()[0]


def test_every_gold_table_is_built(conn):
    from bbdp import transform

    cur = conn.cursor()
    cur.execute("SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = 'GOLD_STAGING'")
    built = {r[0] for r in cur.fetchall()}
    assert set(transform.gold_tables()) <= built


def test_no_blocking_data_quality_failures(conn):
    from bbdp import dq

    results = dq.run_checks(conn, dq.load_checks(), {**conn.variables, "gold": "GOLD_STAGING"})
    assert [(r.check.name, r.failing_rows) for r in results if r.blocks_publish] == []


def test_record_policy_finds_no_conflicts_in_the_fixtures(conn):
    assert scalar(conn, "SELECT COUNT(*) FROM SILVER.RECORD_EXCEPTIONS WHERE REASON <> 'EXACT_DUPLICATE'") == 0
    assert scalar(conn, "SELECT COUNT(*) FROM SILVER.STG_LAHMAN_BATTING") == scalar(
        conn, "SELECT COUNT(*) FROM SILVER.BATTING"
    )


def test_bronze_loads_every_fixture_row(conn):
    with (FIXTURES / "lahman" / "Batting.csv").open(newline="", encoding="utf-8") as fh:
        expected = sum(1 for _ in csv.DictReader(fh))
    assert scalar(conn, "SELECT COUNT(*) FROM BRONZE.LAHMAN_BATTING WHERE _BATCH_ID = %s", (BATCH,)) == expected


def test_silver_row_counts_match_bronze(conn):
    assert scalar(conn, "SELECT COUNT(*) FROM SILVER.BATTING") == scalar(
        conn, "SELECT COUNT(*) FROM BRONZE.LAHMAN_BATTING"
    )
    assert scalar(conn, "SELECT COUNT(*) FROM SILVER.PEOPLE") == scalar(
        conn, "SELECT COUNT(*) FROM BRONZE.LAHMAN_PEOPLE"
    )


def test_team_id_changes_but_franchise_is_stable(conn):
    cur = conn.cursor()
    cur.execute(
        "SELECT FRANCHISE_ID FROM GOLD_STAGING.TEAM_SEASON_SUMMARY "
        "GROUP BY FRANCHISE_ID HAVING COUNT(DISTINCT TEAM_ID) > 1"
    )
    changed = [r[0] for r in cur.fetchall()]
    assert changed, "fixtures should include at least one team id change"
    for franchise in changed:
        cur.execute(
            "SELECT DISTINCT MLB_TEAM_ID FROM GOLD_STAGING.TEAM_SEASON_SUMMARY WHERE FRANCHISE_ID = %s", (franchise,)
        )
        ids = cur.fetchall()
        assert len(ids) == 1 and ids[0][0] is not None


def test_player_ids_reconciled_across_providers(conn):
    cur = conn.cursor()
    cur.execute("SELECT MLBAM_ID, BBREF_ID, ID_MATCH_METHOD FROM GOLD_STAGING.DIM_PLAYER WHERE PLAYER_ID = 'hendegu01'")
    assert tuple(cur.fetchone()) == (683002, "hendegu01", "BBREF_AND_RETRO")
    assert scalar(conn, "SELECT COUNT(*) FROM SILVER.PLAYER_ID_XREF WHERE MLBAM_ID IS NOT NULL") > 2000


def test_season_batting_combines_stints(conn):
    assert scalar(conn, "SELECT COUNT(*) FROM GOLD_STAGING.PLAYER_SEASON_BATTING WHERE STINTS > 1") > 0
    assert scalar(conn, "SELECT SUM(HITS) FROM GOLD_STAGING.PLAYER_SEASON_BATTING") == scalar(
        conn, "SELECT SUM(H) FROM SILVER.BATTING"
    )


def test_rate_stats_follow_definitions(conn):
    cur = conn.cursor()
    cur.execute(
        "SELECT AT_BATS, HITS, BATTING_AVG FROM GOLD_STAGING.PLAYER_SEASON_BATTING "
        "WHERE PLAYER_ID = 'judgeaa01' AND SEASON = 2024"
    )
    at_bats, hits, avg = cur.fetchone()
    assert float(avg) == pytest.approx(round(hits / at_bats, 3))


def test_innings_use_baseball_notation(conn):
    # The digit after the point counts outs (19 outs = 6.1); rates come from IP_OUTS.
    for table in ("PLAYER_SEASON_PITCHING", "PLAYER_CAREER_PITCHING", "TEAM_ROSTERS"):
        wrong = scalar(
            conn,
            f"""SELECT COUNT(*) FROM GOLD_STAGING.{table}
                WHERE IP_OUTS IS NOT NULL
                  AND (INNINGS_PITCHED <> FLOOR(IP_OUTS / 3) + MOD(IP_OUTS, 3) / 10
                       OR MOD(INNINGS_PITCHED * 10, 10) NOT IN (0, 1, 2))""",
        )
        assert wrong == 0, table
    cur = conn.cursor()
    cur.execute(
        "SELECT IP_OUTS, INNINGS_PITCHED, ERA, EARNED_RUNS FROM GOLD_STAGING.PLAYER_SEASON_PITCHING "
        "WHERE MOD(IP_OUTS, 3) = 1 LIMIT 1"
    )
    outs, ip, era, er = cur.fetchone()
    assert float(ip) == outs // 3 + 0.1
    assert float(era) == pytest.approx(round(27 * er / outs, 2))


def test_roster_has_one_primary_position(conn):
    dupes = scalar(
        conn,
        """SELECT COUNT(*) FROM (SELECT SEASON, TEAM_ID, PLAYER_ID FROM GOLD_STAGING.TEAM_ROSTERS
                                 GROUP BY 1, 2, 3 HAVING COUNT(*) > 1)""",
    )
    assert dupes == 0


def test_two_way_player_counts_as_hitter_and_pitcher(conn):
    # SR-001: ohtansh01 is a DH by games in 2025 but also pitched 14 games.
    cur = conn.cursor()
    cur.execute(
        "SELECT PRIMARY_POSITION, BATTING_GAMES, PITCHING_GAMES FROM GOLD_STAGING.TEAM_ROSTERS "
        "WHERE PLAYER_ID = 'ohtansh01' AND SEASON = 2025"
    )
    assert cur.fetchone() == ("DH", 158, 14)


def test_roster_games_are_counted_within_their_domain(conn):
    # SR-002: overall appearances (158 games, 172 starts at any position) are not pitching games.
    cur = conn.cursor()
    cur.execute(
        "SELECT GAMES, GAMES_STARTED, PITCHING_GAMES, PITCHING_GAMES_STARTED FROM GOLD_STAGING.TEAM_ROSTERS "
        "WHERE PLAYER_ID = 'ohtansh01' AND SEASON = 2025"
    )
    assert cur.fetchone() == (158, 172, 14, 14)


def test_season_changes_compare_consecutive_seasons(conn):
    # Performance movers: the change from the previous season, from the season tables' rounded values.
    cur = conn.cursor()
    cur.execute(
        "SELECT PREV_SEASON, PREV_OPS, OPS, OPS_CHANGE FROM GOLD_STAGING.PLAYER_BATTING_CHANGES "
        "WHERE PLAYER_ID = 'hendegu01' AND SEASON = 2025"
    )
    prev_season, prev_ops, ops, change = cur.fetchone()
    assert (prev_season, float(prev_ops), float(ops), float(change)) == (2024, 0.893, 0.787, -0.106)
    cur.execute(
        "SELECT PREV_SEASON, PREV_ERA, ERA, ERA_CHANGE FROM GOLD_STAGING.PLAYER_PITCHING_CHANGES "
        "WHERE PLAYER_ID = 'skubata01' AND SEASON = 2025"
    )
    prev_season, prev_era, era, change = cur.fetchone()
    assert (prev_season, float(prev_era), float(era), float(change)) == (2024, 2.39, 2.21, -0.18)
    # The fixtures start in 2022, so no 2022 season has a previous season to compare with.
    cur.execute("SELECT COUNT(*) FROM GOLD_STAGING.PLAYER_BATTING_CHANGES WHERE SEASON = 2022")
    assert cur.fetchone() == (0,)


def test_last_team_follows_the_final_stint_not_the_most_games(conn):
    # alexasc01 pitched 19 games for COL, then 2 for SFN in 2025, his last season (DA-003).
    cur = conn.cursor()
    cur.execute(
        "SELECT LAST_SEASON, LAST_TEAM_ID, PRIMARY_TEAM_ID FROM GOLD_STAGING.DIM_PLAYER WHERE PLAYER_ID = 'alexasc01'"
    )
    assert tuple(cur.fetchone()) == (2025, "SFN", "COL")


def test_hr_leaders_combine_stints_with_the_same_team(conn):
    # alcanse01 had two 2022 stints with ARI (1 and 5 home runs) around one with SDN (DA-004).
    rows = scalar(
        conn,
        "SELECT COUNT(*) FROM GOLD_STAGING.TEAM_SEASON_HR_LEADERS "
        "WHERE SEASON = 2022 AND TEAM_ID = 'ARI' AND PLAYER_ID = 'alcanse01' AND HOME_RUNS <> 6",
    )
    assert rows == 0
    dupes = scalar(
        conn,
        """SELECT COUNT(*) FROM (SELECT SEASON, TEAM_ID, PLAYER_ID FROM GOLD_STAGING.TEAM_SEASON_HR_LEADERS
                                 GROUP BY 1, 2, 3 HAVING COUNT(*) > 1)""",
    )
    assert dupes == 0


# Runs last: publishing moves the candidate out of GOLD_STAGING.
def test_zz_release_publish_and_rollback(conn):
    from bbdp import transform

    first = "20261214T121500"  # a release id names a publication; BATCH is its source extraction
    transform.publish_release(conn, first)
    assert scalar(conn, "SELECT RELEASE_ID FROM GOLD.RELEASE") == first
    assert scalar(conn, "SELECT SOURCE_BATCH_ID FROM OPS.RELEASE_HISTORY WHERE RELEASE_ID = %s", (first,)) == BATCH
    assert scalar(conn, "SELECT COUNT(*) FROM OPS.RELEASE_INPUTS WHERE RELEASE_ID = %s", (first,)) >= 3

    # Scouting is readable by the scouting role only; the general application role cannot see it.
    cur = conn.cursor()
    cur.execute("SHOW GRANTS ON TABLE GOLD.SCOUTING_LATEST")
    cols = [c[0].lower() for c in cur.description]
    grantees = {r[cols.index("grantee_name")] for r in cur.fetchall() if r[cols.index("privilege")] == "SELECT"}
    assert "BASEBALL_SCOUTING_READER" in grantees and "BASEBALL_APP_READER" not in grantees
    cur.execute(
        "SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES "
        "WHERE TABLE_SCHEMA = 'SILVER' AND TABLE_NAME = 'SCOUTING_REPORTS'"
    )
    assert cur.fetchone()[0] == 0
    pairs = sum(len(transform.lineage_entries(t)) for t in transform.TABLE_SOURCES)
    assert scalar(conn, "SELECT COUNT(*) FROM GOLD.DATA_FRESHNESS") == pairs
    assert scalar(conn, "SELECT STATUS FROM OPS.RELEASE_HISTORY WHERE RELEASE_ID = %s", (first,)) == "PUBLISHED"

    # A roster-only release keeps the legacy lineage of the tables it cloned.
    second = "20261214T133000"
    transform.candidate_from_published(conn)
    transform.publish_release(
        conn, second, kind="ROSTERS", rebuilt_sources=transform.ROSTER_REFRESH, rebuilt_tables=transform.ROSTER_TABLES
    )
    assert scalar(conn, "SELECT RELEASE_ID FROM GOLD.RELEASE") == second
    assert (
        scalar(
            conn,
            "SELECT SOURCE_BATCH_ID FROM GOLD.DATA_FRESHNESS WHERE TABLE_NAME = 'GOLD.PLAYER_SEASON_BATTING'",
        )
        == BATCH
    )

    # Staging is locked after every swap.
    cur.execute("SHOW GRANTS ON TABLE GOLD_STAGING.PLAYER_SEASON_BATTING")
    cols = [c[0].lower() for c in cur.description]
    assert not [
        r
        for r in cur.fetchall()
        if r[cols.index("privilege")] == "SELECT" and r[cols.index("grantee_name")] in transform.READER_ROLES
    ]

    assert transform.rollback_release(conn) == first
    assert scalar(conn, "SELECT RELEASE_ID FROM GOLD.RELEASE") == first
    assert scalar(conn, "SELECT STATUS FROM OPS.RELEASE_HISTORY WHERE RELEASE_ID = %s", (second,)) == "ROLLED_BACK"
    with pytest.raises(transform.ReleaseError, match="rollback refused"):
        transform.rollback_release(conn)  # the withdrawn release is never promoted again
