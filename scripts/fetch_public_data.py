"""Download the public data sets that seed the legacy SQL Server database and the vendor feed.

Sources
-------
* Lahman Baseball Database (via the Lahman R package on GitHub, seasons 1871-2025).
  This plays the role of the club's legacy baseball operations database.
* Chadwick Bureau person register (GitHub). This plays the role of an external
  vendor feed that maps player identifiers across MLBAM, FanGraphs,
  Baseball-Reference, and Retrosheet.
* A small, clearly labeled SYNTHETIC scouting report file, generated
  deterministically, standing in for internal scouting and coaching reports.

Usage:  python scripts/fetch_public_data.py [--data-dir data]
"""

from __future__ import annotations

import argparse
import hashlib
import io
import random
import sys
import urllib.request
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

LAHMAN_RAW = "https://raw.githubusercontent.com/cdalzell/Lahman/master/data/{table}.RData"
REGISTER_RAW = "https://raw.githubusercontent.com/chadwickbureau/register/master/data/people-{shard}.csv"

LAHMAN_TABLES = ["People", "Batting", "Pitching", "Fielding", "Appearances", "Teams", "TeamsFranchises"]
REGISTER_COLUMNS = [
    "key_person",
    "key_uuid",
    "key_mlbam",
    "key_retro",
    "key_bbref",
    "key_fangraphs",
    "name_last",
    "name_first",
    "name_given",
    "birth_year",
    "birth_month",
    "birth_day",
    "mlb_played_first",
    "mlb_played_last",
]


def _download(url: str) -> bytes:
    with urllib.request.urlopen(url, timeout=120) as resp:  # noqa: S310 (fixed https URLs)
        return resp.read()


def fetch_lahman(out_dir: Path) -> None:
    import pyreadr  # imported lazily: only needed for this step

    out_dir.mkdir(parents=True, exist_ok=True)
    for table in LAHMAN_TABLES:
        raw = _download(LAHMAN_RAW.format(table=table))
        tmp = out_dir / f"{table}.RData"
        tmp.write_bytes(raw)
        frame = next(iter(pyreadr.read_r(str(tmp)).values()))
        tmp.unlink()
        # Normalise R factors / pandas extension types to plain text for CSV.
        for col in frame.columns:
            if str(frame[col].dtype) == "category":
                frame[col] = frame[col].astype("string")
            elif frame[col].dtype.kind == "f" and (frame[col].dropna() % 1 == 0).all():
                frame[col] = frame[col].astype("Int64")  # whole numbers with gaps, e.g. birthYear
            elif frame[col].dtype == object:
                numeric = pd.to_numeric(frame[col], errors="coerce")
                if numeric.notna().sum() == frame[col].notna().sum() and (numeric.dropna() % 1 == 0).all():
                    frame[col] = numeric.astype("Int64")
        frame.to_csv(out_dir / f"{table}.csv", index=False)
        print(f"  lahman {table:<16} {len(frame):>8,} rows")


def fetch_register(out_dir: Path, feed_date: date) -> Path:
    """Write the register as a dated vendor drop: landing/chadwick/<date>/people.csv."""
    frames = []
    for shard in "0123456789abcdef":
        raw = _download(REGISTER_RAW.format(shard=shard))
        frame = pd.read_csv(io.BytesIO(raw), dtype=str, usecols=REGISTER_COLUMNS)
        frames.append(frame)
    people = pd.concat(frames, ignore_index=True)
    # Keep MLB-relevant rows only; the full register also covers other sports.
    people = people[people["key_mlbam"].notna() | people["key_bbref"].notna() | people["key_retro"].notna()]
    drop_dir = out_dir / "landing" / "chadwick" / feed_date.isoformat()
    drop_dir.mkdir(parents=True, exist_ok=True)
    target = drop_dir / "people.csv"
    people.to_csv(target, index=False)
    print(f"  register people       {len(people):>8,} rows -> {target}")
    return target


def make_synthetic_scouting(lahman_dir: Path, out_dir: Path, seed: int = 1901) -> None:
    """SYNTHETIC scouting reports for recent players (20-80 scale). Not real evaluations."""
    appearances = pd.read_csv(lahman_dir / "Appearances.csv", usecols=["yearID", "playerID", "G_p", "G_all"])
    recent = appearances[appearances["yearID"] >= 2023]
    players = sorted(recent["playerID"].unique())
    pitchers = set(recent.loc[recent["G_p"] >= recent["G_all"] / 2, "playerID"])
    rng = random.Random(seed)  # noqa: S311 (deterministic demo data, not security-related)
    scouts = ["SC-01", "SC-02", "SC-03", "SC-04", "SC-05", "SC-06"]
    rows = []
    for player_id in players:
        for _ in range(rng.randint(1, 3)):
            is_pitcher = player_id in pitchers
            report_date = date(2025, 3, 1) + timedelta(days=rng.randint(0, 210))

            def grade() -> int:
                return min(80, max(20, int(round(rng.gauss(50, 9) / 5.0) * 5)))

            rows.append(
                {
                    "report_id": hashlib.sha256(f"{player_id}{report_date}{rng.random()}".encode()).hexdigest()[:12],
                    "player_id": player_id,
                    "scout_id": rng.choice(scouts),
                    "report_date": report_date.isoformat(),
                    "report_type": "PRO" if rng.random() < 0.8 else "COACHING",
                    "role": "P" if is_pitcher else "POS",
                    "hit_grade": None if is_pitcher else grade(),
                    "power_grade": None if is_pitcher else grade(),
                    "run_grade": None if is_pitcher else grade(),
                    "field_grade": None if is_pitcher else grade(),
                    "arm_grade": grade(),
                    "fastball_grade": grade() if is_pitcher else None,
                    "command_grade": grade() if is_pitcher else None,
                    "future_value": min(70, max(35, int(round(rng.gauss(45, 6) / 5.0) * 5))),
                    "notes": "SYNTHETIC record generated for demonstration purposes.",
                }
            )
    frame = pd.DataFrame(rows)
    out_dir.mkdir(parents=True, exist_ok=True)
    frame.to_csv(out_dir / "ScoutingReports.csv", index=False)
    print(f"  synthetic scouting     {len(frame):>8,} rows")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--data-dir", default="data", type=Path)
    parser.add_argument("--feed-date", default=date.today().isoformat())
    parser.add_argument("--skip-lahman", action="store_true")
    parser.add_argument("--skip-register", action="store_true")
    args = parser.parse_args(argv)

    lahman_dir = args.data_dir / "lahman"
    if not args.skip_lahman:
        print("Fetching Lahman tables ...")
        fetch_lahman(lahman_dir)
        make_synthetic_scouting(lahman_dir, lahman_dir)
    if not args.skip_register:
        print("Fetching Chadwick register ...")
        fetch_register(args.data_dir, date.fromisoformat(args.feed_date))
    return 0


if __name__ == "__main__":
    sys.exit(main())
