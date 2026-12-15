"""Connections to the legacy SQL Server database and to Snowflake."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager

from bbdp.config import Settings, get_settings


@contextmanager
def mssql(settings: Settings | None = None, database: str | None = None) -> Iterator[object]:
    import pymssql

    s = settings or get_settings()
    conn = pymssql.connect(
        server=s.mssql_host,
        port=s.mssql_port,
        user=s.mssql_user,
        password=s.mssql_password,
        database=database if database is not None else s.mssql_database,
        autocommit=True,
    )
    try:
        yield conn
    finally:
        conn.close()


def _private_key_bytes(path: str) -> bytes:
    from cryptography.hazmat.primitives import serialization

    with open(path, "rb") as fh:
        key = serialization.load_pem_private_key(fh.read(), password=None)
    return key.private_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )


@contextmanager
def snowflake(
    settings: Settings | None = None,
    role: str | None = None,
    warehouse: str | None = None,
    database: str | None = "default",
) -> Iterator[object]:
    """Open a Snowflake connection.  Key-pair auth is preferred over passwords."""
    import snowflake.connector

    s = settings or get_settings()
    kwargs: dict = {
        "account": s.sf_account,
        "user": s.sf_user,
        "role": role or s.sf_role,
        "warehouse": warehouse or s.sf_warehouse,
        "application": "baseball-systems-platform",
        "session_parameters": {"QUERY_TAG": "bbdp"},
    }
    if database == "default":
        kwargs["database"] = s.sf_database
    elif database:
        kwargs["database"] = database
    if s.sf_private_key_path:
        kwargs["private_key"] = _private_key_bytes(s.sf_private_key_path)
    else:
        kwargs["password"] = s.sf_password
    conn = snowflake.connector.connect(**kwargs)
    try:
        yield conn
    finally:
        conn.close()


def run_sql_script(conn, sql_text: str, params: dict | None = None) -> None:
    """Execute a multi-statement script one statement at a time (works on any DB-API cursor)."""
    cur = conn.cursor()
    try:
        for statement in split_statements(sql_text):
            if params:
                for key, value in params.items():
                    statement = statement.replace("{{" + key + "}}", str(value))
            cur.execute(statement)
    finally:
        cur.close()


def split_statements(sql_text: str) -> list[str]:
    """Split on semicolons that end a line, ignoring full-line comments.

    The repository's SQL files keep one statement per block and end each with ';' at
    end of line, so this simple splitter is sufficient and keeps us dependency-free.
    """
    statements, current = [], []
    for line in sql_text.splitlines():
        stripped = line.strip()
        if stripped.startswith("--") and not current:
            continue
        current.append(line)
        if stripped.endswith(";"):
            stmt = "\n".join(current).strip().rstrip(";").strip()
            if stmt and not all(ln.strip().startswith("--") or not ln.strip() for ln in stmt.splitlines()):
                statements.append(stmt)
            current = []
    tail = "\n".join(current).strip()
    if tail and not all(ln.strip().startswith("--") or not ln.strip() for ln in tail.splitlines()):
        statements.append(tail)
    return statements
