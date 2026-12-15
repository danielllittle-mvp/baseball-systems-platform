from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

import pytest

from bbdp import ddl_gen, migrate, reconcile, transform, vendor_feed
from bbdp.catalog import TABLES
from bbdp.connections import split_statements
from bbdp.dq import load_checks
from bbdp.load_bronze import copy_statement

ROOT = Path(__file__).resolve().parent.parent
FIXTURE_REGISTER = Path(__file__).parent / "fixtures" / "chadwick" / "people.csv"


# ------------------------------------------------------------------ infrastructure as code
def test_committed_bronze_migration_matches_catalog():
    committed = (ROOT / "snowflake" / "migrations" / "V002__bronze_legacy_tables.sql").read_text()
    assert committed == ddl_gen.bronze_ddl(), (
        "Run: python -m bbdp.ddl_gen > snowflake/migrations/V002__bronze_legacy_tables.sql"
    )


def test_columns_added_after_v002_have_their_own_migration():
    """A source column added later is created by its own migration, never by editing V002."""
    migrations = ROOT / "snowflake" / "migrations"
    for table in TABLES:
        for column, migration in table.added_columns.items():
            assert column in table.column_names, f"{table.legacy_fqn}: {column} is not a catalog column"
            assert migrate.VERSION_RE.match(migration), f"{migration} is not a migration file name"
            assert migration != "V002__bronze_legacy_tables.sql"
            assert ddl_gen.added_column_ddl(table, column) in (migrations / migration).read_text(), (
                f"{migration} must contain: {ddl_gen.added_column_ddl(table, column)}"
            )


def test_an_added_column_is_left_out_of_v002(monkeypatch):
    from bbdp import catalog

    batting = next(t for t in TABLES if t.bronze_name == "lahman_batting")
    later = catalog.LegacyTable(**{**batting.__dict__, "columns": [*batting.columns, ("newStat", "INT")],
                                   "added_columns": {"newStat": "V011__add_new_stat.sql"}})  # fmt: skip
    monkeypatch.setattr(ddl_gen, "TABLES", [later if t is batting else t for t in TABLES])
    assert ddl_gen.bronze_ddl() == (ROOT / "snowflake" / "migrations" / "V002__bronze_legacy_tables.sql").read_text()
    assert ddl_gen.added_column_ddl(later, "newStat") == (
        "ALTER TABLE BRONZE.LAHMAN_BATTING ADD COLUMN IF NOT EXISTS NEWSTAT VARCHAR;"
    )


def test_migrations_are_ordered_and_unique():
    versions = [m.version for m in migrate.discover()]
    assert versions == sorted(versions)
    assert len(versions) == len(set(versions))


def test_edited_migration_is_refused(tmp_path):
    path = tmp_path / "V001__x.sql"
    path.write_text("SELECT 1;")
    migrations = migrate.discover(tmp_path)
    with pytest.raises(RuntimeError, match="immutable"):
        migrate.plan(migrations, {"001": "a-different-checksum"})
    assert migrate.plan(migrations, {"001": migrations[0].checksum}) == []


def test_template_variables_must_resolve():
    assert migrate.render("USE DATABASE {{database}};", {"database": "X"}) == "USE DATABASE X;"
    with pytest.raises(ValueError):
        migrate.render("GRANT ROLE R TO USER {{engineer_user}};", {})


def test_statement_splitter_handles_comments_and_multiline():
    sql = "-- header\nCREATE TABLE A (\n  X INT\n);\n\n-- next\nSELECT 1;\n"
    assert split_statements(sql) == ["CREATE TABLE A (\n  X INT\n)", "-- next\nSELECT 1"]


# ------------------------------------------------------------------ catalog and loads
def test_catalog_matches_fixture_headers():
    for table in TABLES:
        header = (Path(__file__).parent / "fixtures" / "lahman" / table.csv_file).read_text().splitlines()[0]
        assert header.split(",") == table.column_names, table.legacy_name


def test_copy_statement_maps_every_column_positionally():
    batting = next(t for t in TABLES if t.bronze_name == "lahman_batting")
    sql = copy_statement(batting, "@BRONZE.LANDING/legacy/20261214T120000/x.csv.gz", "20261214T120000")
    assert f"t.${len(batting.column_names)}," in sql
    assert f"t.${len(batting.column_names) + 1}" not in sql
    assert "METADATA$FILE_ROW_NUMBER" in sql and "FORCE = TRUE" in sql


def test_transform_rejects_unsafe_batch_ids():
    with pytest.raises(ValueError):
        transform.render("SELECT '{{batch_id}}'", "x'; DROP TABLE GOLD.DIM_PLAYER; --", "GOLD_STAGING")


# ------------------------------------------------------------------ reconciliation
def test_reconciliation_flags_mismatches_and_missing_partitions():
    batting = next(t for t in TABLES if t.bronze_name == "lahman_batting")
    source = [("2024", 10, 100, 20, 5, 8, 30), ("2025", 12, 120, 25, 6, 9, 31)]
    target = [("2024", 10, 100, 20, 5, 8, 30)]  # 2025 never arrived in Snowflake
    checks = reconcile.compare(batting, source, target)
    _, mismatches = reconcile.summarize(checks)
    assert {c.partition for c in mismatches} == {"2025"}
    assert all(c.target == Decimal(0) for c in mismatches)


def test_reconciliation_passes_when_identical():
    teams = next(t for t in TABLES if t.bronze_name == "lahman_teams")
    rows = [("2025", 30, 2430, 2430, 21000, 21000)]
    assert reconcile.summarize(reconcile.compare(teams, rows, rows))[1] == []


# ------------------------------------------------------------------ vendor feed controls
def test_valid_vendor_file_passes():
    result = vendor_feed.validate_file(FIXTURE_REGISTER)
    # The fixture is a small slice, so only the minimum-volume rule should trip.
    assert all("expected at least" in e for e in result.errors)


def test_vendor_file_with_wrong_header_is_rejected(tmp_path):
    bad = tmp_path / "people.csv"
    bad.write_text("key_person,mlbam\n1,2\n")
    result = vendor_feed.validate_file(bad)
    assert not result.ok and "Unexpected header" in result.errors[0]


def test_vendor_volume_drop_is_rejected(monkeypatch):
    monkeypatch.setattr(vendor_feed, "MIN_ROWS", 1)
    result = vendor_feed.validate_file(FIXTURE_REGISTER, previous_rows=1_000_000)
    assert any("Volume dropped" in e for e in result.errors)


def test_quarantine_moves_file(tmp_path):
    drop = tmp_path / "landing" / "chadwick" / "2026-12-14"
    drop.mkdir(parents=True)
    (drop / "people.csv").write_text("x")
    moved = vendor_feed.quarantine(drop / "people.csv", date(2026, 12, 14))
    assert moved.exists() and not (drop / "people.csv").exists()
    assert "quarantine" in moved.parts


def test_feed_lateness_deadline():
    assert not vendor_feed.is_late(date(2026, 12, 14), datetime(2026, 12, 15, 5, 0), late_after_hours=30)
    assert vendor_feed.is_late(date(2026, 12, 14), datetime(2026, 12, 15, 7, 0), late_after_hours=30)


# ------------------------------------------------------------------ data quality config
def test_data_quality_checks_are_well_formed():
    checks = load_checks()
    assert len(checks) >= 15
    assert any(c.severity == "ERROR" and c.layer == "GOLD" for c in checks)
    assert all(c.sql.strip().upper().startswith(("SELECT", "WITH")) for c in checks)


def test_roster_releases_run_only_checks_that_read_the_candidate(tmp_path):
    roster_checks = load_checks(release_kind="ROSTERS")
    assert {c.name for c in roster_checks} >= {"gold_current_roster_players_in_release"}
    assert all("SILVER." not in c.sql and "BRONZE." not in c.sql for c in roster_checks)
    assert len(load_checks(release_kind="FULL")) == len(load_checks())
    bad = tmp_path / "checks.yml"
    bad.write_text(
        "checks:\n  - {name: x, layer: GOLD, table: T, severity: ERROR, releases: [ROSTERS],"
        " sql: 'SELECT COUNT(*) FROM SILVER.PEOPLE'}\n"
    )
    with pytest.raises(ValueError, match="only the candidate"):
        load_checks(bad)
