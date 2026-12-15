"""The legacy seed load is all or nothing: a bad file or a failed statement never
leaves a legacy table truncated or half loaded.  SQL Server is replaced by a fake
connection that tracks row counts, so the statement order and rollback are tested
without a server."""

from __future__ import annotations

import re
import shutil
from pathlib import Path

import pytest

from bbdp import legacy
from bbdp.catalog import TABLES

FIXTURES = Path(__file__).parent / "fixtures" / "lahman"
SUBSET = [t for t in TABLES if t.csv_file in ("People.csv", "Batting.csv", "Teams.csv")]


class FakeMssql:
    """Records statements and simulates row counts for staging and target tables."""

    def __init__(self, fail_on: str | None = None):
        self.statements: list[str] = []
        self.counts: dict[str, int] = {t.legacy_fqn: 999 for t in SUBSET}  # existing data
        self.fail_on = fail_on
        self.in_transaction = False
        self.snapshot: dict[str, int] = {}
        self._result = None

    def cursor(self):
        return self

    def execute(self, sql: str):
        self.statements.append(sql)
        if self.fail_on and self.fail_on in sql:
            raise RuntimeError(f"simulated failure: {self.fail_on}")
        if sql == "BEGIN TRANSACTION":
            self.in_transaction, self.snapshot = True, dict(self.counts)
        elif sql == "COMMIT TRANSACTION":
            self.in_transaction = False
        elif sql.startswith("IF @@TRANCOUNT > 0 ROLLBACK"):
            if self.in_transaction:
                self.counts, self.in_transaction = self.snapshot, False
        elif m := re.match(r"SELECT TOP 0 .* INTO (\S+) FROM", sql):
            self.counts[m.group(1)] = 0
        elif m := re.match(r"INSERT INTO (#\S+) \(.*?\) VALUES (.*)", sql, re.S):
            self.counts[m.group(1)] += m.group(2).count("), (") + 1
        elif m := re.match(r"TRUNCATE TABLE (\S+)", sql):
            self.counts[m.group(1)] = 0
        elif m := re.match(r"INSERT INTO (\S+) \(.*\) SELECT .* FROM (#\S+)$", sql):
            self.counts[m.group(1)] = self.counts[m.group(2)]
        elif m := re.match(r"SELECT COUNT\(\*\) FROM (\S+)", sql):
            self._result = (self.counts[m.group(1)],)
        return self

    def fetchone(self):
        return self._result


@pytest.fixture()
def seed_dir(tmp_path):
    for t in SUBSET:
        shutil.copy(FIXTURES / t.csv_file, tmp_path / t.csv_file)
    return tmp_path


def rows_in(path: Path) -> int:
    return sum(1 for _ in path.open(encoding="utf-8")) - 1


def test_successful_load_replaces_every_table_in_one_transaction(seed_dir):
    conn = FakeMssql()
    counts = legacy.load_all(conn, seed_dir, SUBSET)
    for t in SUBSET:
        assert conn.counts[t.legacy_fqn] == counts[t.legacy_fqn] == rows_in(seed_dir / t.csv_file)
    begin = conn.statements.index("BEGIN TRANSACTION")
    first_truncate = next(i for i, s in enumerate(conn.statements) if s.startswith("TRUNCATE"))
    assert begin < first_truncate < conn.statements.index("COMMIT TRANSACTION")
    # every file was staged before the transaction began
    assert all(s.startswith("TRUNCATE") is False for s in conn.statements[:begin])


def test_missing_file_changes_nothing(seed_dir):
    (seed_dir / "Teams.csv").unlink()
    conn = FakeMssql()
    with pytest.raises(legacy.LegacyLoadError, match="seed file not found"):
        legacy.load_all(conn, seed_dir, SUBSET)
    assert conn.statements == []  # validation runs before any database statement


def test_missing_column_changes_nothing(seed_dir):
    path = seed_dir / "Batting.csv"
    text = path.read_text(encoding="utf-8").splitlines()
    header = text[0].split(",")
    drop = header.index("HR")
    path.write_text("\n".join(",".join(v for i, v in enumerate(line.split(",")) if i != drop) for line in text) + "\n")
    conn = FakeMssql()
    with pytest.raises(legacy.LegacyLoadError, match="missing columns"):
        legacy.load_all(conn, seed_dir, SUBSET)
    assert conn.statements == []


def test_invalid_value_changes_nothing(seed_dir):
    path = seed_dir / "Batting.csv"
    lines = path.read_text(encoding="utf-8").splitlines()
    header = lines[0].split(",")
    cells = lines[5].split(",")
    cells[header.index("HR")] = "twelve"
    lines[5] = ",".join(cells)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    conn = FakeMssql()
    with pytest.raises(legacy.LegacyLoadError, match="line 6, column HR"):
        legacy.load_all(conn, seed_dir, SUBSET)
    assert conn.statements == []


def test_failure_during_reload_rolls_back_every_table(seed_dir):
    teams = next(t for t in SUBSET if t.csv_file == "Teams.csv")
    conn = FakeMssql(fail_on=f"INSERT INTO {teams.legacy_fqn} (")  # fails after earlier tables were reloaded
    with pytest.raises(RuntimeError, match="simulated failure"):
        legacy.load_all(conn, seed_dir, SUBSET)
    assert "IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION" in conn.statements
    assert "COMMIT TRANSACTION" not in conn.statements
    assert all(conn.counts[t.legacy_fqn] == 999 for t in SUBSET)  # previous contents kept


def test_failure_while_staging_never_truncates(seed_dir):
    conn = FakeMssql(fail_on="INSERT INTO #stage_")
    with pytest.raises(RuntimeError):
        legacy.load_all(conn, seed_dir, SUBSET)
    assert not any(s.startswith(("TRUNCATE", "BEGIN")) for s in conn.statements)
    assert all(conn.counts[t.legacy_fqn] == 999 for t in SUBSET)
