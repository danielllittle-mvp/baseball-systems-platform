"""Settings from environment variables (optionally a local .env file).

Secrets never live in code or in the repository; see .env.example for the keys.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def _load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    # Legacy SQL Server
    mssql_host: str
    mssql_port: int
    mssql_user: str
    mssql_password: str
    mssql_database: str
    # Snowflake
    sf_account: str
    sf_user: str
    sf_password: str | None
    sf_private_key_path: str | None
    sf_role: str
    sf_warehouse: str
    sf_database: str
    # Alerting
    slack_webhook_url: str | None
    feed_late_after_hours: int


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    _load_dotenv(REPO_ROOT / ".env")
    env = os.environ.get
    return Settings(
        data_dir=Path(env("BBDP_DATA_DIR", str(REPO_ROOT / "data"))),
        mssql_host=env("MSSQL_HOST", "localhost"),
        mssql_port=int(env("MSSQL_PORT", "1433")),
        mssql_user=env("MSSQL_USER", "sa"),
        mssql_password=env("MSSQL_SA_PASSWORD", ""),
        mssql_database=env("MSSQL_DATABASE", "BaseballOps"),
        sf_account=env("SNOWFLAKE_ACCOUNT", ""),
        sf_user=env("SNOWFLAKE_USER", ""),
        sf_password=env("SNOWFLAKE_PASSWORD") or None,
        sf_private_key_path=env("SNOWFLAKE_PRIVATE_KEY_PATH") or None,
        sf_role=env("SNOWFLAKE_ROLE", "BASEBALL_ENGINEER"),
        sf_warehouse=env("SNOWFLAKE_WAREHOUSE", "BASEBALL_TRANSFORM_WH"),
        sf_database=env("SNOWFLAKE_DATABASE", "BASEBALL_OPS"),
        slack_webhook_url=env("ALERT_SLACK_WEBHOOK_URL") or None,
        feed_late_after_hours=int(env("FEED_LATE_AFTER_HOURS", "30")),
    )
