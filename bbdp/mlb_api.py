"""MLB Stats API roster ingestion (public endpoint, JSON) into BRONZE.MLB_ROSTER_RAW."""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from datetime import date
from pathlib import Path

from bbdp.config import get_settings

BASE_URL = "https://statsapi.mlb.com/api/v1/teams/{team_id}/roster?rosterType={roster_type}&date={date}"


def fetch_roster(team_id: int, roster_type: str, on_date: date, retries: int = 3) -> dict:
    url = BASE_URL.format(team_id=team_id, roster_type=roster_type, date=on_date.isoformat())
    for attempt in range(1, retries + 1):
        try:
            with urllib.request.urlopen(url, timeout=30) as resp:  # noqa: S310 (fixed https host)
                payload = json.loads(resp.read())
            if "roster" not in payload:
                raise ValueError(f"Unexpected response shape for team {team_id}: keys={sorted(payload)}")
            return payload
        except (urllib.error.URLError, TimeoutError):
            if attempt == retries:
                raise
            time.sleep(2**attempt)  # exponential backoff on transient errors
    raise RuntimeError("unreachable")


def save_payload(payload: dict, team_id: int, roster_type: str, on_date: date) -> Path:
    out = get_settings().data_dir / "landing" / "mlb_roster" / on_date.isoformat()
    out.mkdir(parents=True, exist_ok=True)
    path = out / f"{team_id}_{roster_type}.json"
    path.write_text(json.dumps(payload))
    return path


def load_payload(
    conn, payload: dict, team_id: int, roster_type: str, on_date: date, batch_id: str, source_file: str
) -> None:
    """Replace one club's roster snapshot for a date, all or nothing.

    The delete and the insert run in one explicit transaction, as the legacy and vendor loads
    do, so a failure between them can never leave the club without its previous snapshot.
    """
    cur = conn.cursor()
    cur.execute("BEGIN TRANSACTION")
    try:
        cur.execute(
            "DELETE FROM BRONZE.MLB_ROSTER_RAW WHERE TEAM_ID = %s AND ROSTER_TYPE = %s AND ROSTER_DATE = %s",
            (team_id, roster_type, on_date.isoformat()),
        )
        cur.execute(
            "INSERT INTO BRONZE.MLB_ROSTER_RAW "
            "(TEAM_ID, ROSTER_TYPE, ROSTER_DATE, PAYLOAD, _BATCH_ID, _SOURCE_FILE, _LOADED_AT) "
            "SELECT %s, %s, %s, PARSE_JSON(%s), %s, %s, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ",
            (team_id, roster_type, on_date.isoformat(), json.dumps(payload), batch_id, source_file),
        )
        if cur.rowcount != 1:
            raise RuntimeError(f"Roster insert for team {team_id} {roster_type} {on_date} wrote {cur.rowcount} rows")
        cur.execute("COMMIT")
    except Exception:
        cur.execute("ROLLBACK")
        raise
