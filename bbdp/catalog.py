"""Single source of truth for the legacy tables being migrated.

Every downstream step (SQL Server DDL, legacy load, extract, Snowflake bronze DDL,
COPY column lists, and source-to-target reconciliation) is generated from this
catalog, so adding a table is a one-place change.
"""

from __future__ import annotations

from dataclasses import dataclass, field

I, D3 = "INT", "DECIMAL(10,3)"


def V(n: int) -> str:
    return f"VARCHAR({n})"


@dataclass(frozen=True)
class LegacyTable:
    legacy_schema: str  # schema in SQL Server
    legacy_name: str  # table in SQL Server
    csv_file: str  # seed file under data/lahman
    columns: list[tuple[str, str]]  # (column, SQL Server type)
    primary_key: list[str]
    bronze_name: str  # table in Snowflake BRONZE schema
    partition_column: str | None = "yearID"  # reconciliation grain
    measures: list[str] = field(default_factory=list)  # summed during reconciliation
    # Source columns added after the table was first created in BRONZE (migration V002), with
    # the migration that adds each one, for example {"newColumn": "V011__add_new_column.sql"}.
    # V002 is never edited once applied, so it is generated without these columns, and each
    # added column is created by its own ALTER TABLE migration (CONTRIBUTING.md).
    added_columns: dict[str, str] = field(default_factory=dict)

    @property
    def legacy_fqn(self) -> str:
        return f"{self.legacy_schema}.{self.legacy_name}"

    @property
    def column_names(self) -> list[str]:
        return [c for c, _ in self.columns]


TABLES: list[LegacyTable] = [
    LegacyTable(
        "dbo", "People", "People.csv",
        [("playerID", V(9)), ("birthYear", I), ("birthMonth", I), ("birthDay", I), ("birthCity", V(50)),
         ("birthCountry", V(30)), ("birthState", V(30)), ("deathYear", I), ("deathMonth", I), ("deathDay", I),
         ("deathCountry", V(30)), ("deathState", V(30)), ("deathCity", V(50)), ("nameFirst", V(30)),
         ("nameLast", V(30)), ("nameGiven", V(60)), ("weight", I), ("height", I), ("bats", V(1)),
         ("throws", V(1)), ("debut", V(10)), ("bbrefID", V(9)), ("finalGame", V(10)), ("retroID", V(8)),
         ("deathDate", V(10)), ("birthDate", V(10))],
        ["playerID"], "lahman_people", partition_column=None, measures=["weight", "height"],
    ),
    LegacyTable(
        "dbo", "Batting", "Batting.csv",
        [("playerID", V(9)), ("yearID", I), ("stint", I), ("teamID", V(3)), ("lgID", V(3)), ("G", I), ("AB", I),
         ("R", I), ("H", I), ("X2B", I), ("X3B", I), ("HR", I), ("RBI", I), ("SB", I), ("CS", I), ("BB", I),
         ("SO", I), ("IBB", I), ("HBP", I), ("SH", I), ("SF", I), ("GIDP", I)],
        ["playerID", "yearID", "stint"], "lahman_batting", measures=["AB", "H", "HR", "BB", "SO"],
    ),
    LegacyTable(
        "dbo", "Pitching", "Pitching.csv",
        [("playerID", V(9)), ("yearID", I), ("stint", I), ("teamID", V(3)), ("lgID", V(3)), ("W", I), ("L", I),
         ("G", I), ("GS", I), ("CG", I), ("SHO", I), ("SV", I), ("IPouts", I), ("H", I), ("ER", I), ("HR", I),
         ("BB", I), ("SO", I), ("BAOpp", D3), ("ERA", D3), ("IBB", I), ("WP", I), ("HBP", I), ("BK", I),
         ("BFP", I), ("GF", I), ("R", I), ("SH", I), ("SF", I), ("GIDP", I)],
        ["playerID", "yearID", "stint"], "lahman_pitching", measures=["IPouts", "ER", "SO", "BB"],
    ),
    LegacyTable(
        "dbo", "Fielding", "Fielding.csv",
        [("playerID", V(9)), ("yearID", I), ("stint", I), ("teamID", V(3)), ("lgID", V(3)), ("POS", V(2)),
         ("G", I), ("GS", I), ("InnOuts", I), ("PO", I), ("A", I), ("E", I), ("DP", I), ("PB", I), ("WP", I),
         ("SB", I), ("CS", I), ("ZR", I)],
        ["playerID", "yearID", "stint", "POS"], "lahman_fielding", measures=["PO", "A", "E"],
    ),
    LegacyTable(
        "dbo", "Appearances", "Appearances.csv",
        [("yearID", I), ("teamID", V(3)), ("lgID", V(3)), ("playerID", V(9)), ("G_all", I), ("GS", I),
         ("G_batting", I), ("G_defense", I), ("G_p", I), ("G_c", I), ("G_1b", I), ("G_2b", I), ("G_3b", I),
         ("G_ss", I), ("G_lf", I), ("G_cf", I), ("G_rf", I), ("G_of", I), ("G_dh", I), ("G_ph", I), ("G_pr", I)],
        ["yearID", "teamID", "playerID"], "lahman_appearances", measures=["G_all", "G_p"],
    ),
    LegacyTable(
        "dbo", "Teams", "Teams.csv",
        [("yearID", I), ("lgID", V(3)), ("teamID", V(3)), ("franchID", V(3)), ("divID", V(1)), ("Rank", I),
         ("G", I), ("Ghome", I), ("W", I), ("L", I), ("DivWin", V(1)), ("WCWin", V(1)), ("LgWin", V(1)),
         ("WSWin", V(1)), ("R", I), ("AB", I), ("H", I), ("X2B", I), ("X3B", I), ("HR", I), ("BB", I), ("SO", I),
         ("SB", I), ("CS", I), ("HBP", I), ("SF", I), ("RA", I), ("ER", I), ("ERA", D3), ("CG", I), ("SHO", I),
         ("SV", I), ("IPouts", I), ("HA", I), ("HRA", I), ("BBA", I), ("SOA", I), ("E", I), ("DP", I),
         ("FP", D3), ("name", V(60)), ("park", V(100)), ("attendance", I), ("BPF", I), ("PPF", I),
         ("teamIDBR", V(3)), ("teamIDlahman45", V(3)), ("teamIDretro", V(3))],
        ["yearID", "teamID"], "lahman_teams", measures=["W", "L", "R", "RA"],
    ),
    LegacyTable(
        "dbo", "TeamsFranchises", "TeamsFranchises.csv",
        [("franchID", V(3)), ("franchName", V(60)), ("active", V(1)), ("NAassoc", V(3))],
        ["franchID"], "lahman_teams_franchises", partition_column=None,
    ),
    LegacyTable(
        "scouting", "ScoutingReports", "ScoutingReports.csv",
        [("report_id", V(12)), ("player_id", V(9)), ("scout_id", V(10)), ("report_date", V(10)),
         ("report_type", V(10)), ("role", V(3)), ("hit_grade", I), ("power_grade", I), ("run_grade", I),
         ("field_grade", I), ("arm_grade", I), ("fastball_grade", I), ("command_grade", I),
         ("future_value", I), ("notes", V(200))],
        ["report_id"], "scouting_reports", partition_column=None, measures=["future_value"],
    ),
]

BY_BRONZE_NAME = {t.bronze_name: t for t in TABLES}

# Metadata columns appended to every bronze table.  Bronze keeps every column as
# text so a malformed source value can never fail a load; silver applies types.
BRONZE_METADATA_COLUMNS = [
    ("_BATCH_ID", "VARCHAR(20)"),
    ("_SOURCE_FILE", "VARCHAR(500)"),
    ("_SOURCE_ROW", "NUMBER(38,0)"),
    ("_LOADED_AT", "TIMESTAMP_NTZ"),
]
