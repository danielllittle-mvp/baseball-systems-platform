"""Data quality checks defined in checks.yml and executed as plain SQL."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

import yaml

CHECKS_FILE = Path(__file__).with_name("checks.yml")


@dataclass(frozen=True)
class DQCheck:
    name: str
    layer: str
    table: str
    severity: str
    sql: str
    description: str = ""
    threshold: int = 0
    # Kinds of release the check gates.  Checks that read SILVER or BRONZE gate full builds
    # only; checks that read the candidate alone can also gate roster releases.
    releases: tuple[str, ...] = ("FULL",)

    def render(self, variables: dict[str, str]) -> str:
        sql = self.sql
        for key, value in variables.items():
            sql = sql.replace("{{" + key + "}}", value)
        return sql


@dataclass(frozen=True)
class DQResult:
    check: DQCheck
    failing_rows: int

    @property
    def passed(self) -> bool:
        return self.failing_rows <= self.check.threshold

    @property
    def blocks_publish(self) -> bool:
        return not self.passed and self.check.severity == "ERROR"


RELEASE_KINDS = {"FULL", "ROSTERS"}


def load_checks(
    path: Path = CHECKS_FILE, layers: set[str] | None = None, release_kind: str | None = None
) -> list[DQCheck]:
    from bbdp import record_policy

    raw = yaml.safe_load(path.read_text())["checks"]
    if path == CHECKS_FILE:
        raw += record_policy.numeric_checks()  # one per legacy table, generated from the catalog
    checks = [DQCheck(**{k: (tuple(v) if k == "releases" else v) for k, v in item.items()}) for item in raw]
    names = [c.name for c in checks]
    if len(names) != len(set(names)):
        raise ValueError("Duplicate data quality check names")
    for c in checks:
        if c.severity not in {"ERROR", "WARN"}:
            raise ValueError(f"{c.name}: severity must be ERROR or WARN")
        if not set(c.releases) <= RELEASE_KINDS:
            raise ValueError(f"{c.name}: releases must be drawn from {sorted(RELEASE_KINDS)}")
        if "ROSTERS" in c.releases and re.search(r"\b(SILVER|BRONZE)\.", c.sql):
            raise ValueError(f"{c.name}: a check that gates roster releases may read only the candidate")
    return [
        c
        for c in checks
        if (layers is None or c.layer in layers) and (release_kind is None or release_kind in c.releases)
    ]


def run_checks(conn, checks: list[DQCheck], variables: dict[str, str]) -> list[DQResult]:
    cur = conn.cursor()
    results = []
    for check in checks:
        cur.execute(check.render(variables))
        failing = int(cur.fetchone()[0] or 0)
        results.append(DQResult(check, failing))
    return results


def record_results(conn, run_id: str, results: list[DQResult]) -> None:
    cur = conn.cursor()
    for r in results:
        cur.execute(
            "INSERT INTO OPS.DQ_RESULTS (RUN_ID, CHECK_NAME, LAYER, TABLE_NAME, SEVERITY, FAILING_ROWS, "
            "THRESHOLD, STATUS, DESCRIPTION, CHECKED_AT) "
            "SELECT %s, %s, %s, %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ",
            (
                run_id,
                r.check.name,
                r.check.layer,
                r.check.table,
                r.check.severity,
                r.failing_rows,
                r.check.threshold,
                "PASS" if r.passed else "FAIL",
                r.check.description,
            ),
        )
