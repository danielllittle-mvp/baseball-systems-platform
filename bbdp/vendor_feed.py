"""External vendor feed (Chadwick register): arrival, validation, quarantine, load.

The vendor drops one file per day at landing/chadwick/<YYYY-MM-DD>/people.csv.
  * Late or missing files are recorded and alerted (the Airflow sensor retries).
  * Invalid files (wrong columns, empty keys, non-numeric ids, or a sudden drop
    in volume) are moved to landing/quarantine and never reach BRONZE.
  * Valid files are loaded to BRONZE.CHADWICK_PEOPLE, one batch per feed date.
"""

from __future__ import annotations

import csv
import shutil
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from pathlib import Path

from bbdp.config import get_settings

FEED = "chadwick_register"
EXPECTED_COLUMNS = [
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
MIN_ROWS = 50_000
MAX_VOLUME_DROP = 0.05  # reject a file 5% smaller than the last accepted one
MAX_BAD_ID_ROWS = 100


class FeedNotArrived(Exception):
    """Raised while the file is not there yet; the sensor will retry."""


class FeedRejected(Exception):
    """Raised when a file fails validation and has been quarantined."""


@dataclass
class Validation:
    rows: int = 0
    errors: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.errors


def feed_path(feed_date: date, data_dir: Path | None = None) -> Path:
    base = data_dir or get_settings().data_dir
    return base / "landing" / "chadwick" / feed_date.isoformat() / "people.csv"


def is_late(feed_date: date, now: datetime, late_after_hours: int) -> bool:
    deadline = datetime.combine(feed_date, datetime.min.time()) + timedelta(hours=late_after_hours)
    return now > deadline


def validate_file(path: Path, previous_rows: int | None = None) -> Validation:
    result = Validation()
    with path.open(newline="", encoding="utf-8") as fh:
        reader = csv.reader(fh)
        header = next(reader, [])
        if header != EXPECTED_COLUMNS:
            missing = sorted(set(EXPECTED_COLUMNS) - set(header))
            extra = sorted(set(header) - set(EXPECTED_COLUMNS))
            result.errors.append(f"Unexpected header. missing={missing} extra={extra}")
            return result
        idx = {name: i for i, name in enumerate(header)}
        bad_ids = blank_keys = 0
        for row in reader:
            result.rows += 1
            if len(row) != len(header):
                result.errors.append(f"Row {result.rows + 1} has {len(row)} fields, expected {len(header)}")
                return result
            if not row[idx["key_person"]].strip():
                blank_keys += 1
            for col in ("key_mlbam", "key_fangraphs"):
                value = row[idx[col]].strip()
                if value and not value.isdigit():
                    bad_ids += 1
    if blank_keys:
        result.errors.append(f"{blank_keys} rows have a blank key_person")
    if bad_ids > MAX_BAD_ID_ROWS:
        result.errors.append(f"{bad_ids} rows have non-numeric MLBAM or FanGraphs ids")
    if result.rows < MIN_ROWS:
        result.errors.append(f"Only {result.rows:,} rows; expected at least {MIN_ROWS:,}")
    if previous_rows and result.rows < previous_rows * (1 - MAX_VOLUME_DROP):
        result.errors.append(f"Volume dropped from {previous_rows:,} to {result.rows:,} rows (> {MAX_VOLUME_DROP:.0%})")
    return result


def quarantine(path: Path, feed_date: date) -> Path:
    target_dir = path.parents[2] / "quarantine" / f"chadwick_{feed_date.isoformat()}"
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / path.name
    shutil.move(str(path), target)
    return target


def record_arrival(conn, feed_date: date, file_name: str | None, rows: int | None, status: str, message: str) -> None:
    conn.cursor().execute(
        "INSERT INTO OPS.FEED_ARRIVALS (FEED, FEED_DATE, FILE_NAME, ROW_COUNT, STATUS, MESSAGE, RECORDED_AT) "
        "SELECT %s, %s, %s, %s, %s, %s, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ",
        (FEED, feed_date.isoformat(), file_name, rows, status, message[:4000]),
    )


def previous_accepted_rows(conn, feed_date: date) -> int | None:
    cur = conn.cursor()
    cur.execute(
        "SELECT ROW_COUNT FROM OPS.FEED_ARRIVALS WHERE FEED = %s AND STATUS = 'ACCEPTED' AND FEED_DATE < %s "
        "ORDER BY FEED_DATE DESC LIMIT 1",
        (FEED, feed_date.isoformat()),
    )
    row = cur.fetchone()
    return int(row[0]) if row else None


def load_feed(conn, path: Path, feed_date: date, batch_id: str, expected_rows: int | None = None) -> int:
    """Load a validated file as the feed for its date, replacing any earlier file for that date.

    The delete and the COPY run in one transaction, with the row count checked before
    COMMIT: if the replacement fails, the previously accepted feed for the date is kept.
    """
    stage_dir = f"@BRONZE.LANDING/vendor/chadwick/{feed_date.isoformat()}"
    cols = ", ".join(c.upper() for c in EXPECTED_COLUMNS)
    positions = ", ".join(f"t.${i}" for i in range(1, len(EXPECTED_COLUMNS) + 1))
    cur = conn.cursor()
    cur.execute(f"PUT 'file://{path.resolve().as_posix()}' {stage_dir} AUTO_COMPRESS = TRUE OVERWRITE = TRUE")
    cur.execute("BEGIN TRANSACTION")
    try:
        cur.execute("DELETE FROM BRONZE.CHADWICK_PEOPLE WHERE _FEED_DATE = %s", (feed_date.isoformat(),))
        cur.execute(
            f"COPY INTO BRONZE.CHADWICK_PEOPLE ({cols}, _FEED_DATE, _BATCH_ID, _SOURCE_FILE, _SOURCE_ROW, _LOADED_AT) "
            f"FROM (SELECT {positions}, '{feed_date.isoformat()}'::DATE, '{batch_id}', METADATA$FILENAME, "
            f"METADATA$FILE_ROW_NUMBER, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ FROM {stage_dir}/{path.name}.gz t) "
            "FILE_FORMAT = (FORMAT_NAME = 'BRONZE.CSV_WITH_HEADER') ON_ERROR = ABORT_STATEMENT FORCE = TRUE"
        )
        loaded = sum(int(r[3]) for r in cur.fetchall() if r and str(r[1]).upper() == "LOADED")
        if expected_rows is not None and loaded != expected_rows:
            raise RuntimeError(f"Validated {expected_rows:,} rows but loaded {loaded:,}")
        cur.execute("COMMIT")
    except Exception:
        cur.execute("ROLLBACK")
        raise
    return loaded
