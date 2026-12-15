"""Record policy for legacy extracts: duplicates, conflicts, invalid keys, numeric conversion.

Silver used to keep the last row per natural key, which is deterministic but silent: a
repeated delivery and two contradictory statements of the same fact were treated alike.
This module generates, from the catalog, one staging step per legacy table that applies
an explicit policy before any silver SQL reads the data:

  Condition                         Treatment
  Exact duplicate (same values)     One row kept; the repeat counted in SILVER.RECORD_EXCEPTIONS
  Same key, different values        Every version quarantined in SILVER.RECORD_EXCEPTIONS and
                                    left out of silver; a data quality ERROR blocks the release
  Missing or non-numeric key part   Quarantined and left out; data quality ERROR
  Unexpected duplicate volume       Data quality WARN
  Corrected record (a later batch)  Version history kept: bronze is append-only by batch, so
                                    every delivered version remains queryable by _BATCH_ID

The silver SQL then reads SILVER.STG_<table>, which holds exactly one valid row per key.
Numeric conversion failures (text that is not a number, which TRY_CAST would silently turn
into NULL) are counted for every numeric column of every legacy table by numeric_checks().
"""

from __future__ import annotations

from bbdp.catalog import TABLES, LegacyTable

EXCEPTIONS_TABLE = "SILVER.RECORD_EXCEPTIONS"
NUMERIC_TYPES = ("INT", "DECIMAL")


def _is_numeric(sql_type: str) -> bool:
    return sql_type.upper().startswith(NUMERIC_TYPES)


def _key_exprs(table: LegacyTable) -> list[str]:
    """Normalized natural key expressions: trimmed text, or integers for numeric key columns."""
    types = dict(table.columns)
    return [
        f"TRY_CAST({c.upper()} AS INTEGER)" if _is_numeric(types[c]) else f"TRIM({c.upper()})"
        for c in table.primary_key
    ]


def _invalid_key(table: LegacyTable) -> str:
    types = dict(table.columns)
    parts = []
    for c in table.primary_key:
        col = c.upper()
        if _is_numeric(types[c]):
            parts.append(f"TRY_CAST({col} AS INTEGER) IS NULL")
        else:
            parts.append(f"NULLIF(TRIM({col}), '') IS NULL")
    return " OR ".join(parts)


def staging_table(table: LegacyTable) -> str:
    return f"SILVER.STG_{table.bronze_name.upper()}"


def statements() -> list[str]:
    """SQL run before the silver files, in order.  {{batch_id}} is the legacy batch."""
    out = [
        f"""CREATE OR REPLACE TABLE {EXCEPTIONS_TABLE} (
    BATCH_ID          VARCHAR(20)   NOT NULL,
    SOURCE_TABLE      VARCHAR(100)  NOT NULL,
    NATURAL_KEY       VARCHAR(500),
    REASON            VARCHAR(30)   NOT NULL,  -- EXACT_DUPLICATE, CONFLICTING_VALUES, INVALID_KEY
    SOURCE_ROWS       NUMBER(38,0)  NOT NULL,  -- rows delivered for this key
    DISTINCT_VERSIONS NUMBER(38,0)  NOT NULL,  -- distinct sets of values among them
    SOURCE_ROW_NUMBERS VARCHAR(4000),          -- _SOURCE_ROW of each, to find them in bronze
    RECORDED_AT       TIMESTAMP_NTZ NOT NULL
)"""
    ]
    for table in TABLES:
        bronze = f"BRONZE.{table.bronze_name.upper()}"
        keys = ", ".join(_key_exprs(table))
        key_text = " || '/' || ".join(f"COALESCE({e}::VARCHAR, '?')" for e in _key_exprs(table))
        values = ", ".join(c.upper() for c in table.column_names)
        rows = (
            f"SELECT b.*, HASH({values}) AS _ROW_HASH, ({_invalid_key(table)}) AS _INVALID_KEY "
            f"FROM {bronze} AS b WHERE _BATCH_ID = '{{{{batch_id}}}}'"
        )
        out.append(
            f"""INSERT INTO {EXCEPTIONS_TABLE}
SELECT '{{{{batch_id}}}}', '{table.bronze_name.upper()}', {key_text},
       CASE WHEN BOOLOR_AGG(_INVALID_KEY) THEN 'INVALID_KEY'
            WHEN COUNT(DISTINCT _ROW_HASH) > 1 THEN 'CONFLICTING_VALUES'
            ELSE 'EXACT_DUPLICATE' END,
       COUNT(*), COUNT(DISTINCT _ROW_HASH),
       LISTAGG(_SOURCE_ROW::VARCHAR, ',') WITHIN GROUP (ORDER BY _SOURCE_ROW),
       CURRENT_TIMESTAMP()::TIMESTAMP_NTZ
FROM ({rows})
GROUP BY {keys}
HAVING COUNT(*) > 1 OR BOOLOR_AGG(_INVALID_KEY)"""
        )
        out.append(
            f"""CREATE OR REPLACE TRANSIENT TABLE {staging_table(table)} AS
SELECT * EXCLUDE (_ROW_HASH, _INVALID_KEY)
FROM ({rows})
WHERE NOT _INVALID_KEY
-- a key whose rows disagree is quarantined, never resolved by picking one
QUALIFY MIN(_ROW_HASH) OVER (PARTITION BY {keys}) = MAX(_ROW_HASH) OVER (PARTITION BY {keys})
    -- exact repeats collapse to the first delivered row
    AND ROW_NUMBER() OVER (PARTITION BY {keys} ORDER BY _SOURCE_ROW) = 1"""
        )
    return out


def numeric_checks() -> list[dict]:
    """One data quality check per legacy table: numeric text that does not convert."""
    checks = []
    for table in TABLES:
        numeric = [c.upper() for c, t in table.columns if _is_numeric(t)]
        if not numeric:
            continue
        failures = "\n      OR ".join(f"({c} IS NOT NULL AND TRY_CAST({c} AS NUMBER(38, 3)) IS NULL)" for c in numeric)
        checks.append(
            {
                "name": f"bronze_numeric_values_{table.bronze_name}",
                "layer": "SILVER",
                "table": f"BRONZE.{table.bronze_name.upper()}",
                "severity": "ERROR",
                "description": (
                    f"Every numeric column of {table.legacy_fqn} converts ({len(numeric)} columns).  A value that does "
                    "not would otherwise become NULL silently, indistinguishable from a value that was never recorded."
                ),
                "sql": f"SELECT COUNT(*) FROM BRONZE.{table.bronze_name.upper()}\n"
                f"WHERE _BATCH_ID = '{{{{batch_id}}}}'\n  AND ({failures})",
            }
        )
    return checks
