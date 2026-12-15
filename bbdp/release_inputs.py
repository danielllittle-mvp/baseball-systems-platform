"""The exact source inputs of a GOLD release.

Every release records what it was built from, one row per input:

  LEGACY_DB        the legacy extract batch
  VENDOR_REGISTER  the vendor identifier register file (feed date and load batch)
  MLB_ROSTERS      one row per expected club and roster type: the snapshot used, or MISSING
  CLUB_REFERENCE   the franchise to MLB team mapping versioned with the code (a fingerprint)

The rows are written to GOLD_STAGING.RELEASE_INPUTS before the gold SQL runs.  The gold
SQL reads its roster snapshots from that table rather than choosing "the latest" itself,
so the release holds exactly the inputs its transformations used.  The table is published
with the release, and copied to OPS.RELEASE_INPUTS (keyed by release id) so that a past
release can be rebuilt from the same inputs after its schema has been overwritten.

Expected roster coverage comes from configuration (ROSTER_EXPECTED_TEAM_IDS and
ROSTER_EXPECTED_TYPES, default all 30 clubs, 40-man rosters), so an intentional partial or
historical load can say what it expects; the roster completeness checks compare with it.
"""

from __future__ import annotations

import hashlib
import os
from dataclasses import dataclass, replace
from datetime import date, datetime

from bbdp.transform import (
    CANDIDATE,
    CLUB_REFERENCE,
    LEGACY_DB,
    MLB_ROSTERS,
    TRANSFORM_DIR,
    VENDOR_REGISTER,
    ReleaseError,
)

ALL_MLB_TEAM_IDS = (
    108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 133,
    134, 135, 136, 137, 138, 139, 140, 141, 142, 143, 144, 145, 146, 147, 158,
)  # fmt: skip

COLUMNS = (
    "SOURCE",
    "INPUT_KEY",
    "TEAM_ID",
    "ROSTER_TYPE",
    "SOURCE_BATCH_ID",
    "SOURCE_EFFECTIVE_DATE",
    "SOURCE_LOADED_AT",
    "EXPECTED",
    "STATUS",
)
DDL = """CREATE OR REPLACE TABLE {schema}.RELEASE_INPUTS (
    SOURCE                VARCHAR(40)   NOT NULL,  -- LEGACY_DB, VENDOR_REGISTER, MLB_ROSTERS, CLUB_REFERENCE
    INPUT_KEY             VARCHAR(100)  NOT NULL,  -- e.g. 136/40Man for a club's roster
    TEAM_ID               INTEGER,                 -- MLB team id (rosters only)
    ROSTER_TYPE           VARCHAR(20),             -- rosters only
    SOURCE_BATCH_ID       VARCHAR(40),             -- the load batch used (null if MISSING)
    SOURCE_EFFECTIVE_DATE DATE,                    -- the date the input describes
    SOURCE_LOADED_AT      TIMESTAMP_NTZ,           -- when it was extracted or received
    EXPECTED              BOOLEAN       NOT NULL,  -- part of the configured expectation
    STATUS                VARCHAR(20)   NOT NULL   -- RECEIVED or MISSING
)"""


@dataclass(frozen=True)
class ReleaseInput:
    source: str
    input_key: str
    team_id: int | None = None
    roster_type: str | None = None
    batch_id: str | None = None
    effective_date: date | None = None
    loaded_at: datetime | None = None
    expected: bool = True
    status: str = "RECEIVED"

    def row(self) -> tuple:
        return (
            self.source,
            self.input_key,
            self.team_id,
            self.roster_type,
            self.batch_id,
            self.effective_date,
            self.loaded_at,
            self.expected,
            self.status,
        )


@dataclass(frozen=True)
class RosterExpectation:
    team_ids: tuple[int, ...] = ALL_MLB_TEAM_IDS
    roster_types: tuple[str, ...] = ("40Man",)

    @classmethod
    def from_environment(cls) -> RosterExpectation:
        """ROSTER_EXPECTED_TEAM_IDS: comma-separated MLB team ids, unset for all 30, or `none` for a
        release that intentionally carries no current rosters (a first install, offline CI)."""
        teams = os.environ.get("ROSTER_EXPECTED_TEAM_IDS", "").strip()
        types = os.environ.get("ROSTER_EXPECTED_TYPES", "").strip()
        if teams.lower() == "none":
            team_ids: tuple[int, ...] = ()
        else:
            team_ids = tuple(int(t) for t in teams.split(",") if t.strip()) if teams else ALL_MLB_TEAM_IDS
        return cls(team_ids, tuple(t.strip() for t in types.split(",") if t.strip()) if types else ("40Man",))


# ---------------------------------------------------------------- resolving inputs
def legacy_input(batch_id: str) -> ReleaseInput:
    """A legacy batch id is its extraction timestamp; the extract describes the database that day."""
    extracted = datetime.strptime(batch_id, "%Y%m%dT%H%M%S")
    return ReleaseInput(LEGACY_DB, "LEGACY", batch_id=batch_id, effective_date=extracted.date(), loaded_at=extracted)


def reference_input() -> ReleaseInput:
    """The franchise mapping is code; its fingerprint identifies the version a release used."""
    digest = hashlib.sha256((TRANSFORM_DIR / "silver" / "030_teams.sql").read_bytes()).hexdigest()[:12]
    return ReleaseInput(CLUB_REFERENCE, "FRANCHISE_MLB_TEAM", batch_id=f"ref-{digest}")


def vendor_input(cur) -> ReleaseInput:
    """The newest accepted vendor register file."""
    cur.execute(
        "SELECT _FEED_DATE, MAX_BY(_BATCH_ID, _LOADED_AT), MAX(_LOADED_AT) FROM BRONZE.CHADWICK_PEOPLE "
        "WHERE _FEED_DATE = (SELECT MAX(_FEED_DATE) FROM BRONZE.CHADWICK_PEOPLE) GROUP BY _FEED_DATE"
    )
    row = cur.fetchone()
    if not row:
        raise ReleaseError("No accepted vendor register file in BRONZE; run vendor-register first")
    return ReleaseInput(VENDOR_REGISTER, "REGISTER", batch_id=row[1], effective_date=row[0], loaded_at=row[2])


def roster_inputs(cur, as_of: date, expectation: RosterExpectation) -> list[ReleaseInput]:
    """The newest snapshot per club and roster type on or before `as_of`, and every expected one missing."""
    cur.execute(
        "SELECT TEAM_ID, ROSTER_TYPE, ROSTER_DATE, _BATCH_ID, _LOADED_AT FROM BRONZE.MLB_ROSTER_RAW "
        "WHERE ROSTER_DATE <= %s "
        "QUALIFY ROW_NUMBER() OVER (PARTITION BY TEAM_ID, ROSTER_TYPE ORDER BY ROSTER_DATE DESC, _LOADED_AT DESC) = 1",
        (as_of.isoformat(),),
    )
    found = {(int(r[0]), r[1]): r for r in cur.fetchall()}
    expected = {(t, rt) for t in expectation.team_ids for rt in expectation.roster_types}
    out = [
        ReleaseInput(MLB_ROSTERS, f"{t}/{rt}", t, rt, r[3], r[2], r[4], expected=(t, rt) in expected)
        for (t, rt), r in sorted(found.items())
    ]
    out += [
        ReleaseInput(MLB_ROSTERS, f"{t}/{rt}", t, rt, expected=True, status="MISSING")
        for t, rt in sorted(expected - set(found))
    ]
    return out


def resolve_full(cur, legacy_batch_id: str, as_of: date, expectation: RosterExpectation) -> list[ReleaseInput]:
    return [
        legacy_input(legacy_batch_id),
        vendor_input(cur),
        reference_input(),
        *roster_inputs(cur, as_of, expectation),
    ]


def silver_variables(inputs: list[ReleaseInput]) -> dict[str, str]:
    """Template values for the silver SQL: the legacy batch and the vendor file to read."""
    legacy, vendor = one(inputs, LEGACY_DB), one(inputs, VENDOR_REGISTER)
    return {
        "batch_id": legacy.batch_id,
        "vendor_feed_date": vendor.effective_date.isoformat(),
        "vendor_batch_id": vendor.batch_id,
    }


def one(inputs: list[ReleaseInput], source: str) -> ReleaseInput:
    matches = [i for i in inputs if i.source == source]
    if len(matches) != 1:
        raise ReleaseError(f"Expected exactly one {source} input, found {len(matches)}")
    return matches[0]


# ---------------------------------------------------------------- storing inputs
def _insert(cur, table: str, rows: list[tuple], extra: tuple = ()) -> None:
    columns = (*(("RELEASE_ID",) if extra else ()), *COLUMNS)
    cur.executemany(
        f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({', '.join(['%s'] * len(columns))})",
        [(*extra, *r) for r in rows],
    )


def write_candidate(conn, inputs: list[ReleaseInput]) -> None:
    """Record the inputs of a full build in GOLD_STAGING, before the gold SQL reads them."""
    cur = conn.cursor()
    cur.execute(DDL.format(schema=CANDIDATE))
    _insert(cur, f"{CANDIDATE}.RELEASE_INPUTS", [i.row() for i in inputs])


def replace_candidate_source(conn, source: str, inputs: list[ReleaseInput]) -> None:
    """Swap one source's inputs in a candidate cloned from the live release (a roster refresh)."""
    cur = conn.cursor()
    cur.execute(f"DELETE FROM {CANDIDATE}.RELEASE_INPUTS WHERE SOURCE = %s", (source,))
    _insert(cur, f"{CANDIDATE}.RELEASE_INPUTS", [i.row() for i in inputs])


def _from_row(r) -> ReleaseInput:
    return ReleaseInput(r[0], r[1], r[2], r[3], r[4], r[5], r[6], bool(r[7]), r[8])


def read_candidate(cur) -> list[ReleaseInput]:
    cur.execute(f"SELECT {', '.join(COLUMNS)} FROM {CANDIDATE}.RELEASE_INPUTS")
    return [_from_row(r) for r in cur.fetchall()]


def persist(cur, release_id: str, inputs: list[ReleaseInput]) -> None:
    cur.execute("DELETE FROM OPS.RELEASE_INPUTS WHERE RELEASE_ID = %s", (release_id,))
    _insert(cur, "OPS.RELEASE_INPUTS", [i.row() for i in inputs], extra=(release_id,))


def recorded(cur, release_id: str) -> list[ReleaseInput]:
    cur.execute(f"SELECT {', '.join(COLUMNS)} FROM OPS.RELEASE_INPUTS WHERE RELEASE_ID = %s", (release_id,))
    return [_from_row(r) for r in cur.fetchall()]


# ---------------------------------------------------------------- restoring inputs
def unavailable(cur, inputs: list[ReleaseInput]) -> list[str]:
    """Inputs that BRONZE no longer holds exactly (a batch replaced, or a reference changed)."""
    problems = []
    for i in inputs:
        if i.status != "RECEIVED":
            continue
        if i.source == LEGACY_DB:
            cur.execute("SELECT COUNT(*) FROM BRONZE.LAHMAN_PEOPLE WHERE _BATCH_ID = %s", (i.batch_id,))
        elif i.source == VENDOR_REGISTER:
            cur.execute(
                "SELECT COUNT(*) FROM BRONZE.CHADWICK_PEOPLE WHERE _FEED_DATE = %s AND _BATCH_ID = %s",
                (i.effective_date, i.batch_id),
            )
        elif i.source == MLB_ROSTERS:
            cur.execute(
                "SELECT COUNT(*) FROM BRONZE.MLB_ROSTER_RAW "
                "WHERE TEAM_ID = %s AND ROSTER_TYPE = %s AND ROSTER_DATE = %s AND _BATCH_ID = %s",
                (i.team_id, i.roster_type, i.effective_date, i.batch_id),
            )
        elif i.source == CLUB_REFERENCE:
            if i.batch_id != reference_input().batch_id:
                problems.append(f"{i.source}: the franchise mapping has changed since ({i.batch_id})")
            continue
        if not (cur.fetchone() or (0,))[0]:
            problems.append(f"{i.source} {i.input_key}: batch {i.batch_id} is no longer in BRONZE")
    return problems


def for_restoration(cur, from_release: str) -> list[ReleaseInput]:
    """The recorded inputs of a published release, verified to be still available in BRONZE."""
    inputs = recorded(cur, from_release)
    if not inputs:
        raise ReleaseError(
            f"No recorded inputs for release {from_release} (published before inputs were recorded); "
            "it cannot be restored exactly"
        )
    problems = unavailable(cur, inputs)
    if problems:
        raise ReleaseError(f"Release {from_release} cannot be rebuilt exactly: " + "; ".join(problems))
    return [replace(i) for i in inputs]
