"""Smoke test of an installed environment: each layer, as far as it is configured.

    python scripts/smoke_test.py                 # every check; unconfigured layers are skipped
    python scripts/smoke_test.py --skip api web  # leave out layers that are not running

Checks, in installation order:
  seed      data/lahman seed files exist, have every column, and hold valid values
  sqlserver legacy tables match the seed files row for row      (needs MSSQL_SA_PASSWORD)
  snowflake migrations applied; GOLD holds a complete release    (needs SNOWFLAKE_ACCOUNT)
  api       /api/health answers; with a token (--token or API_TOKEN when AUTH_MODE=oidc),
            /api/config reports the live release and /api/seasons loads  (API at --api-url)
  web       the web app answers at --web-url

Prints PASS, FAIL, or SKIP per check and exits 1 if any check failed.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bbdp.catalog import TABLES  # noqa: E402
from bbdp.config import get_settings  # noqa: E402

CHECKS = ("seed", "sqlserver", "snowflake", "api", "web")


class Skip(Exception):
    """The layer is not configured; nothing to check."""


def check_seed() -> str:
    from bbdp.legacy import LegacyLoadError, validate_file

    seed_dir = get_settings().data_dir / "lahman"
    if not seed_dir.is_dir():
        raise AssertionError(f"{seed_dir} not found; run: make data")
    try:
        total = sum(validate_file(t, seed_dir / t.csv_file) for t in TABLES)
    except LegacyLoadError as exc:
        raise AssertionError(str(exc)) from exc
    return f"{len(TABLES)} files, {total:,} rows"


def check_sqlserver() -> str:
    from bbdp.connections import mssql
    from bbdp.legacy import validate_file

    s = get_settings()
    if not s.mssql_password:
        raise Skip("MSSQL_SA_PASSWORD not set")
    seed_dir = s.data_dir / "lahman"
    with mssql() as conn:
        cur = conn.cursor()
        for t in TABLES:
            cur.execute(f"SELECT COUNT_BIG(*) FROM {t.legacy_fqn}")
            loaded, expected = int(cur.fetchone()[0]), validate_file(t, seed_dir / t.csv_file)
            if loaded != expected:
                raise AssertionError(f"{t.legacy_fqn}: {loaded:,} rows, seed file has {expected:,}; run: make legacy")
    return f"{len(TABLES)} legacy tables match their seed files"


def check_snowflake() -> str:
    from bbdp import migrate, transform
    from bbdp.connections import snowflake

    if not get_settings().sf_account:
        raise Skip("SNOWFLAKE_ACCOUNT not set")
    with snowflake(role="BASEBALL_ENGINEER", warehouse="BASEBALL_TRANSFORM_WH") as conn:
        cur = conn.cursor()
        cur.execute("SELECT VERSION FROM OPS.SCHEMA_HISTORY")
        applied = {r[0] for r in cur.fetchall()}
        pending = [m.version for m in migrate.discover() if m.version not in applied]
        if pending:
            raise AssertionError(f"migrations not applied: {pending}; run: make snowflake-migrate")
        release = transform._release_id(cur, "GOLD")
        if release is None:
            raise AssertionError("GOLD holds no published release yet; run: make vendor-feed pipeline")
        missing = sorted(set(transform.gold_tables()) - transform._tables_in(cur, "GOLD"))
        if missing:
            raise AssertionError(f"release {release} is missing tables {missing}")
    return f"migrations current; GOLD release {release} complete"


def _get(url: str, token: str | None = None) -> tuple[int, bytes]:
    if not url.startswith(("http://", "https://")):
        raise ValueError(f"only http(s) URLs are checked: {url}")
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    request = urllib.request.Request(url, headers=headers)  # noqa: S310  (scheme checked above)
    try:
        with urllib.request.urlopen(request, timeout=15) as resp:  # noqa: S310  (local http URLs from the command line)
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:  # an answer, but an error: report its body
        return exc.code, exc.read()


def check_api(base: str, token: str | None) -> str:
    try:
        status, body = _get(f"{base}/api/health")
    except OSError as exc:
        raise AssertionError(f"no answer from {base} ({exc}); start it with: make app-up") from exc
    health = json.loads(body)
    if status != 200 or health.get("status") != "ok":
        raise AssertionError(f"/api/health returned {status}: {health}")
    status, body = _get(f"{base}/api/config", token)
    if status == 401:
        raise AssertionError("the API requires a token (AUTH_MODE=oidc); pass --token or set API_TOKEN")
    config = json.loads(body)
    if status != 200:
        raise AssertionError(f"/api/config returned {status}: {config}")
    status, body = _get(f"{base}/api/seasons", token)
    seasons = json.loads(body)
    if status != 200 or not seasons:
        raise AssertionError(f"/api/seasons returned {status}: {seasons}")
    roles = ", ".join(config.get("user", {}).get("roles", [])) or "none"
    return f"healthy, release {config.get('release')}, latest season {seasons[0]}, roles: {roles}"


def check_web(base: str) -> str:
    try:
        status, body = _get(base)
    except OSError as exc:
        raise AssertionError(f"no answer from {base} ({exc}); start it with: make app-up") from exc
    if status != 200 or b'<div id="root"' not in body:
        raise AssertionError(f"{base} returned {status} without the application page")
    return f"application page served at {base}"


def run(checks: dict[str, Callable[[], str]]) -> int:
    failed = 0
    for name, fn in checks.items():
        try:
            print(f"PASS  {name:<10} {fn()}")
        except Skip as exc:
            print(f"SKIP  {name:<10} {exc}")
        except Exception as exc:  # report every layer, then fail at the end
            failed += 1
            print(f"FAIL  {name:<10} {exc}")
    return 1 if failed else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--skip", nargs="*", default=[], choices=CHECKS, help="checks to leave out")
    parser.add_argument("--api-url", default="http://localhost:4000")
    parser.add_argument("--web-url", default="http://localhost:8080")
    parser.add_argument("--token", default=os.environ.get("API_TOKEN"), help="access token when AUTH_MODE=oidc")
    args = parser.parse_args(argv)
    available = {
        "seed": check_seed,
        "sqlserver": check_sqlserver,
        "snowflake": check_snowflake,
        "api": lambda: check_api(args.api_url.rstrip("/"), args.token),
        "web": lambda: check_web(args.web_url.rstrip("/")),
    }
    return run({k: v for k, v in available.items() if k not in args.skip})


if __name__ == "__main__":
    sys.exit(main())
