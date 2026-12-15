"""Run and step logging to OPS.PIPELINE_RUNS / OPS.STEP_RUNS, plus alerting."""

from __future__ import annotations

import json
import logging
import traceback
import urllib.request
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime

from bbdp.config import get_settings

log = logging.getLogger("bbdp")


def new_batch_id(now: datetime | None = None) -> str:
    """Sortable batch identifier, e.g. 20261214T231500."""
    return (now or datetime.now(UTC)).strftime("%Y%m%dT%H%M%S")


def alert(title: str, detail: str) -> None:
    """Send an alert to Slack when a webhook is configured; always log it."""
    log.error("ALERT: %s | %s", title, detail)
    url = get_settings().slack_webhook_url
    if not url:
        return
    body = json.dumps({"text": f":rotating_light: *{title}*\n{detail[:2500]}"}).encode()
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"})  # noqa: S310
    try:
        urllib.request.urlopen(req, timeout=10)  # noqa: S310 (operator-configured https webhook)
    except Exception:  # alerting must never mask the original failure
        log.exception("Could not deliver alert to Slack")


class RunLog:
    def __init__(self, conn, pipeline: str, batch_id: str | None, triggered_by: str = "manual"):
        self.conn = conn
        self.pipeline = pipeline
        self.batch_id = batch_id
        self.run_id = str(uuid.uuid4())
        self.triggered_by = triggered_by

    def _exec(self, sql: str, params: tuple) -> None:
        cur = self.conn.cursor()
        try:
            cur.execute(sql, params)
        finally:
            cur.close()

    def start(self) -> None:
        self._exec(
            "INSERT INTO OPS.PIPELINE_RUNS (RUN_ID, PIPELINE, BATCH_ID, TRIGGERED_BY, STARTED_AT, STATUS) "
            "SELECT %s, %s, %s, %s, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ, 'RUNNING'",
            (self.run_id, self.pipeline, self.batch_id, self.triggered_by),
        )

    def finish(self, status: str, message: str | None = None) -> None:
        self._exec(
            "UPDATE OPS.PIPELINE_RUNS SET STATUS = %s, MESSAGE = %s, FINISHED_AT = CURRENT_TIMESTAMP()::TIMESTAMP_NTZ "
            "WHERE RUN_ID = %s",
            (status, (message or "")[:4000], self.run_id),
        )

    @contextmanager
    def step(self, name: str) -> Iterator[dict]:
        """Record a step; the body may set info['rows'] and info['message']."""
        info: dict = {"rows": None, "message": None}
        started = datetime.now(UTC).replace(tzinfo=None)
        log.info("[%s] %s ...", self.pipeline, name)
        try:
            yield info
        except Exception as exc:
            self._step_row(name, started, "FAILED", info["rows"], f"{exc}\n{traceback.format_exc()}"[:4000])
            raise
        self._step_row(name, started, "SUCCEEDED", info["rows"], info["message"])

    def _step_row(self, name, started, status, rows, message) -> None:
        self._exec(
            "INSERT INTO OPS.STEP_RUNS (RUN_ID, STEP, STARTED_AT, FINISHED_AT, STATUS, ROWS_AFFECTED, MESSAGE) "
            "SELECT %s, %s, %s, CURRENT_TIMESTAMP()::TIMESTAMP_NTZ, %s, %s, %s",
            (self.run_id, name, started, status, rows, message),
        )


@contextmanager
def pipeline_run(conn, pipeline: str, batch_id: str | None, triggered_by: str = "manual") -> Iterator[RunLog]:
    run = RunLog(conn, pipeline, batch_id, triggered_by)
    run.start()
    try:
        yield run
    except Exception as exc:
        run.finish("FAILED", str(exc))
        alert(f"{pipeline} failed (batch {batch_id})", str(exc))
        raise
    run.finish("SUCCEEDED")
