# Snowflake operations

## Roles (least privilege)

| Role | Can do | Used by |
|---|---|---|
| `BASEBALL_APP_READER` | Read `GOLD` (except scouting) and `OPS` | API service user, general connection |
| `BASEBALL_SCOUTING_READER` | Read the `SCOUTING` schema and `GOLD.SCOUTING_LATEST`; not inherited by analysts | API service user's scouting connection; individual scouting staff |
| `BASEBALL_ANALYST` | Read `SILVER` and `GOLD`, except scouting (inherits app reader) | Analysts, research and development |
| `BASEBALL_LOADER` | Write `BRONZE` and `OPS`, use the landing stage | Ingestion service user |
| `BASEBALL_TRANSFORMER` | Read `BRONZE`; build `SILVER` and `GOLD_STAGING`; owns `GOLD` and `GOLD_STAGING` so it can publish releases by schema swap; write `OPS` | Transformation service user |
| `BASEBALL_ENGINEER` | Owns the database; inherits all of the above; can create the transient CI test database | Data engineers, CI |

All schemas use managed access, so only the schema owner grants on objects inside them.  Future grants cover tables created later, including those replaced on every build.

## Warehouses

| Warehouse | Size | Auto-suspend | Statement timeout | Workload |
|---|---|---|---|---|
| `BASEBALL_LOAD_WH` | X-Small | 60 s | 30 min | `PUT` / `COPY` |
| `BASEBALL_TRANSFORM_WH` | X-Small | 60 s | 30 min | Silver, gold, checks, reconciliation |
| `BASEBALL_APP_WH` | X-Small | 60 s | 2 min | Application API and analyst queries |

Separate warehouses keep interactive queries from queuing behind loads and make credits attributable by workload.  Size up a warehouse only when query history shows spilling to storage; add multi-cluster scaling only when it shows queuing.

## Cost controls

* `BASEBALL_MONTHLY_RM` resource monitor across all three warehouses: notify at 75 percent, suspend at 100 percent, suspend immediately at 110 percent.
* Auto-suspend at 60 seconds and statement timeouts on every warehouse.
* All pipeline queries carry `QUERY_TAG = 'bbdp'` for attribution.
* Gold is published by schema swap, a metadata operation that uses no compute, and partial refreshes start from a zero-copy clone of the live release.
* Application reads are kept cheap: the API caches slow-changing queries for up to five minutes (never across releases; see the architecture document), Snowflake's result cache serves repeated identical queries without warehouse time, and the app warehouse suspends after 60 idle seconds ([decision 0009](decisions/0009-api-reads-snowflake-directly.md)).  The release check itself is a one-row query that Snowflake normally answers from its result cache.
* `snowflake/ops/cost_monitoring.sql` attributes credits to the app warehouse separately, so the cost of interactive use is visible on its own.
* Review: `snowflake/ops/cost_monitoring.sql`.

## Query tuning

`snowflake/ops/query_tuning.sql` lists the slowest statements with the signals that explain them:

| Signal | Indicates | Typical fix |
|---|---|---|
| `PARTITIONS_SCANNED` close to `PARTITIONS_TOTAL` | Poor pruning | Filter on a well-clustered column; consider a clustering key on a large table |
| Bytes spilled to local or remote storage | Not enough memory | Reduce data earlier in the query, or size up the warehouse |
| `QUEUED_OVERLOAD_TIME` | Contention | Separate workloads, or enable multi-cluster |
| Large `COMPILATION_TIME` | Very complex SQL | Simplify, or stage intermediate results |

At the current data volume (about 500,000 legacy rows), every table fits in a handful of micro-partitions and clustering keys would add cost without benefit.  The decision point is documented in the query file: check `SYSTEM$CLUSTERING_INFORMATION` once season-level tables grow, for example when pitch-level data is added.

## Infrastructure as code

* `snowflake/account/`: account-level objects, idempotent, applied with `python -m bbdp.migrate account` as `ACCOUNTADMIN`.
* `snowflake/migrations/`: versioned schema changes applied once each with `python -m bbdp.migrate up`, recorded in `OPS.SCHEMA_HISTORY` with a SHA-256 checksum.  Editing an applied migration is refused; changes go in a new migration.
* `python -m bbdp.migrate status` shows applied and pending migrations.
