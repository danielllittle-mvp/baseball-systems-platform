"""A Snowflake test double for GOLD releases.

It models what the release logic depends on: two schema objects whose names are exchanged
by ALTER SCHEMA ... SWAP (tables and table grants travel with the object, as in Snowflake),
release records, lineage rows, the OPS.RELEASE_HISTORY table, and SHOW GRANTS.  Failures
can be injected before a statement runs (``fail_on``) or after it took effect
(``fail_after``, an ambiguous failure such as a lost connection).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime

from bbdp import transform

TABLES = transform.gold_tables()
NOW = datetime(2026, 12, 14, 6, 0, 0)


@dataclass
class SchemaObject:
    tables: dict[str, str] = field(default_factory=dict)  # table -> release id ("built" for fresh tables)
    grants: dict[str, set[str]] = field(default_factory=dict)  # table -> roles with SELECT
    freshness: list[tuple] = field(default_factory=list)


class FakeSnowflake:
    def __init__(self, fail_on: str | None = None, fail_after: str | None = None, fail_once_swapped: str | None = None):
        self.schemas = {"GOLD": SchemaObject(), "GOLD_STAGING": SchemaObject()}
        self.history: dict[str, dict] = {}
        self.statements: list[str] = []
        self.fail_on, self.fail_after = fail_on, fail_after
        self.fail_once_swapped, self.swapped = fail_once_swapped, False  # fail only after a swap took effect
        self.vendor = ("20261213T050000", date(2026, 12, 13), datetime(2026, 12, 13, 5, 0))
        self.rosters = ("20261214T130000", date(2026, 12, 14), datetime(2026, 12, 14, 13, 0))
        self._rows: list[tuple] = []

    # --- arranging state
    def publish_state(self, schema: str, release: str, tables=TABLES, history: bool = True, previous=None):
        obj = SchemaObject({t: release for t in tables} | {"DATA_FRESHNESS": release, "RELEASE": release})
        obj.freshness = [
            (f"GOLD.{t}", s, release, date(2026, 12, 1), NOW, NOW) for t in tables for s in transform.TABLE_SOURCES[t]
        ]
        if schema == "GOLD":
            obj.grants = {t: {transform.reader_for(t)} for t in obj.tables}
        self.schemas[schema] = obj
        if history:
            status = "PUBLISHED" if schema == "GOLD" else "SUPERSEDED"
            self.history[release] = {"previous": previous, "status": status, "published_at": NOW, "kind": "FULL"}

    def live_release(self):
        return self.schemas["GOLD"].tables.get("RELEASE")

    def readable(self, schema: str) -> set[str]:
        """Tables in a schema that some reader role can SELECT."""
        return {t for t, roles in self.schemas[schema].grants.items() if roles}

    # --- DB-API surface
    def cursor(self):
        return self

    def executemany(self, sql: str, rows):
        for row in rows:
            self.execute(sql, row)

    def execute(self, sql: str, params=None):
        self.statements.append(sql)
        if self.fail_on and self.fail_on in sql:
            raise RuntimeError(f"simulated failure: {self.fail_on}")
        if self.swapped and self.fail_once_swapped and self.fail_once_swapped in sql:
            raise RuntimeError(f"simulated failure: {self.fail_once_swapped}")
        self._apply(" ".join(sql.split()), params)
        if self.fail_after and self.fail_after in sql:
            raise RuntimeError(f"simulated lost connection after: {self.fail_after}")
        return self

    def _apply(self, s: str, p):  # noqa: C901 - one branch per statement shape
        self._rows = []
        if s.startswith("SELECT TABLE_NAME, ROW_COUNT, LAST_ALTERED FROM INFORMATION_SCHEMA.TABLES"):
            self._rows = [(t, 100, NOW) for t in self.schemas[p[0]].tables]
        elif m := re.match(r"SELECT RELEASE_ID FROM (GOLD\w*)\.RELEASE", s):
            self._rows = [(self.schemas[m.group(1)].tables["RELEASE"],)]
        elif m := re.match(r"DROP TABLE (?:IF EXISTS )?(\w+)\.(\w+)", s):
            obj = self.schemas[m.group(1)]
            obj.tables.pop(m.group(2), None)
            obj.grants.pop(m.group(2), None)
        elif m := re.match(r"CREATE OR REPLACE TABLE (\w+)\.(\w+) CLONE (\w+)\.(\w+)", s):
            target, source = self.schemas[m.group(1)], self.schemas[m.group(3)]
            target.tables[m.group(2)] = source.tables[m.group(4)]
            target.grants.pop(m.group(2), None)  # a clone of a table does not copy its grants
            if m.group(2) == "DATA_FRESHNESS":
                target.freshness = list(source.freshness)
        elif m := re.match(r"CREATE OR REPLACE TABLE (\w+)\.DATA_FRESHNESS \(", s):
            self.schemas[m.group(1)].tables["DATA_FRESHNESS"] = "built"
            self.schemas[m.group(1)].freshness = []
        elif m := re.match(r"INSERT INTO (GOLD\w*)\.DATA_FRESHNESS", s):
            self.schemas[m.group(1)].freshness.append(tuple(p))
        elif m := re.match(r"SELECT TABLE_NAME, SOURCE, SOURCE_BATCH_ID.* FROM (\w+)\.DATA_FRESHNESS", s):
            self._rows = [r[:6] for r in self.schemas[m.group(1)].freshness]
        elif m := re.match(r"CREATE OR REPLACE TABLE (\w+)\.RELEASE AS SELECT", s):
            self.schemas[m.group(1)].tables["RELEASE"] = p[0]
        elif m := re.match(r"CREATE OR REPLACE TABLE (\w+)\.(\w+) AS", s):
            self.schemas[m.group(1)].tables[m.group(2)] = "built"
        elif "FROM BRONZE.CHADWICK_PEOPLE" in s:
            self._rows = [self.vendor]
        elif "FROM BRONZE.MLB_ROSTER_RAW" in s:
            self._rows = [self.rosters]
        elif m := re.match(r"GRANT SELECT ON TABLE (\w+)\.(\w+) TO ROLE (\w+)", s):
            self.schemas[m.group(1)].grants.setdefault(m.group(2), set()).add(m.group(3))
        elif m := re.match(r"REVOKE SELECT ON ALL TABLES IN SCHEMA (\w+) FROM ROLE (\w+)", s):
            for roles in self.schemas[m.group(1)].grants.values():
                roles.discard(m.group(2))
        elif m := re.match(r"SHOW GRANTS ON TABLE (\w+)\.(\w+)", s):
            roles = self.schemas[m.group(1)].grants.get(m.group(2), set())
            self._rows = [(NOW, "SELECT", "TABLE", m.group(2), "ROLE", r, "false", "X") for r in sorted(roles)]
        elif m := re.match(r"ALTER SCHEMA (\w+) SWAP WITH (\w+)", s):
            a, b = m.group(1), m.group(2)
            self.schemas[a], self.schemas[b] = self.schemas[b], self.schemas[a]
            self.swapped = True
        elif s.startswith("GRANT USAGE"):
            pass
        else:
            self._history(s, p)

    def _history(self, s: str, p):
        h = self.history
        if s.startswith("SELECT RELEASE_ID, PREVIOUS_RELEASE_ID, STATUS, PUBLISHED_AT FROM OPS.RELEASE_HISTORY"):
            e = h.get(p[0])
            self._rows = [(p[0], e["previous"], e["status"], e["published_at"])] if e else []
        elif s.startswith("SELECT RELEASE_ID FROM OPS.RELEASE_HISTORY WHERE STATUS = 'PREPARED'"):
            self._rows = [(r,) for r, e in h.items() if e["status"] == "PREPARED"]
        elif s.startswith("DELETE FROM OPS.RELEASE_HISTORY"):
            if p[0] in h and h[p[0]]["status"] in ("PREPARED", "FAILED"):
                del h[p[0]]
        elif s.startswith("INSERT INTO OPS.RELEASE_HISTORY (RELEASE_ID, PREVIOUS_RELEASE_ID"):
            h[p[0]] = {"previous": p[1], "kind": p[2], "status": "PREPARED", "published_at": None, "batch": p[3]}
        elif s.startswith("INSERT INTO OPS.RELEASE_HISTORY (RELEASE_ID, KIND"):
            h[p[0]] = {"previous": None, "kind": "UNKNOWN", "status": "PUBLISHED", "published_at": NOW}
        elif s.startswith("UPDATE OPS.RELEASE_HISTORY"):
            status, detail, release = p
            h[release].update(status=status, detail=detail)
            if "PUBLISHED_AT" in s and h[release]["published_at"] is None:
                h[release]["published_at"] = NOW
        else:
            raise AssertionError(f"FakeSnowflake does not understand: {s[:120]}")

    def fetchall(self):
        return self._rows

    def fetchone(self):
        return self._rows[0] if self._rows else None


def built_candidate(conn: FakeSnowflake, previous: str = "20261213T060000") -> None:
    """GOLD serves `previous`; GOLD_STAGING holds a freshly built, unpublished candidate."""
    conn.publish_state("GOLD", previous)
    transform.begin_candidate(conn)
    for t in TABLES:
        conn.schemas["GOLD_STAGING"].tables[t] = "built"
