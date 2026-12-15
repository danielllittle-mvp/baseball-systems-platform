# Architecture

## Layers

| Layer | Schema | Contents | Rules |
|---|---|---|---|
| Landing | `BRONZE.LANDING` stage | Extracted legacy files, vendor drops, API payloads | Files are immutable once loaded |
| Bronze | `BRONZE` | Source records exactly as received, every column as text, plus `_BATCH_ID`, `_SOURCE_FILE`, `_SOURCE_ROW`, `_LOADED_AT` | Append-only by batch; a re-run replaces only its own batch |
| Silver | `SILVER` | Typed, deduplicated, conformed records; player identifier cross-reference; exceptions for stewards | Built only from a batch that passed reconciliation |
| Gold | `GOLD_STAGING`, then `GOLD` | Consumer-ready tables for reports, models, and applications | Published only when no ERROR data quality check failed |
| Operations | `OPS` | Pipeline and step runs, reconciliation, parity, data quality, feed arrivals, schema history | Written by every run; read by the data health page |

Keeping every bronze column as text means a malformed source value can never fail a load.  Silver applies types with `TRY_CAST`, and a data quality check counts any value that failed to parse, so the problem is reported with its batch and source row instead of stopping ingestion.

## Legacy migration flow

```mermaid
sequenceDiagram
  participant AF as Airflow
  participant MS as SQL Server
  participant SF as Snowflake
  AF->>MS: extract each catalog table (ordered by primary key)
  AF->>SF: PUT files to stage, COPY INTO BRONZE (batch id)
  AF->>MS: source counts and sums by season
  AF->>SF: target counts and sums by season (same batch)
  alt any mismatch
    AF-->>AF: fail, alert, keep consumers on current GOLD
  else all match
    AF->>SF: build SILVER, build GOLD_STAGING
    AF->>SF: run data quality checks
    alt blocking check failed
      AF-->>AF: fail, alert, GOLD unchanged
    else passed
      AF->>SF: clone GOLD_STAGING tables into GOLD
      AF->>MS: legacy report aggregates
      AF->>SF: GOLD aggregates (parity)
    end
  end
```

`bbdp/catalog.py` is the single description of the legacy tables.  The SQL Server DDL, the extract, the bronze DDL (generated into `V002`), the `COPY` column lists, and the reconciliation queries are all derived from it, and a test fails if the committed migration drifts from the catalog.

## Cutover approach

Each legacy report has a gold rebuild and a parity specification (`bbdp/parity.py`).  A downstream report, model, or application moves from the SQL Server view to the gold table only after:

1. source-to-bronze reconciliation matches for the batch,
2. gold publishes with no blocking data quality failures, and
3. parity between the legacy view and the gold table holds within tolerance.

Until then, consumers stay on the legacy view.  The migration therefore proceeds report by report, and each cutover is reversible by pointing the consumer back.

## Identifier reconciliation

The same player appears under different ids at each provider.  `SILVER.PLAYER_ID_XREF` links the club's legacy id to MLBAM (MLB Stats API and Statcast), FanGraphs, Baseball-Reference, and Retrosheet through the vendor register:

* match on Baseball-Reference id, then Retrosheet id;
* use a match only when it is one-to-one in both directions;
* classify the result (`BBREF_AND_RETRO`, `BBREF`, `RETRO`, `CONFLICT`, `AMBIGUOUS`, `UNMATCHED`);
* never publish a vendor id for a conflicting or ambiguous record; list it in `PLAYER_ID_EXCEPTIONS`.

On the real data this surfaces genuine source defects: legacy records that carry another player's Baseball-Reference or Retrosheet id, and players whose two ids point to different vendor records.  Team ids receive the same treatment: franchises are the stable key, because a relocation or rebranding issues a new team id.

## Application

```mermaid
flowchart LR
  WEB[React app] -->|REST| API
  WEB -->|POST /api/assistant| API
  GQL[GraphQL clients] -->|/api/graphql| API
  API[Express + TypeScript] --> REPO[Repository: all SQL, bound parameters]
  REPO --> SF[(Snowflake GOLD/OPS<br/>BASEBALL_APP_READER on BASEBALL_APP_WH)]
  API --> CL[Claude Messages API]
```

* One repository module holds every query.  REST routes, GraphQL resolvers, and the assistant's tools call it, so all three return identical numbers.
* Input is validated with zod before any query; values are always bound parameters, and the few interpolated tokens (sort columns, limits) come from allow-lists or validated integers.
* GraphQL resolves nested players through a per-request DataLoader, so a 40-player roster costs one batched lookup.
* The API connects as a key-pair service user with a role that can only read `GOLD` and `OPS`, on its own X-Small warehouse with a two-minute statement timeout and 60-second auto-suspend.
* Slow-changing queries are cached in the API for five minutes, and Snowflake's result cache serves repeated identical queries without warehouse time; gold is republished daily.  Why the API reads Snowflake directly rather than a separate application database: [decision 0009](decisions/0009-api-reads-snowflake-directly.md).

## AI assistant

The assistant answers questions by calling tools that wrap the repository's read-only queries (`app/api/src/assistant/tools.ts`).  It cannot write SQL or change data, every tool input is validated, tool use is capped per question, and each answer lists the lookups behind it.  Scouting data is labeled synthetic in the system prompt.  See [decision 0007](decisions/0007-ai-assistant-uses-tools-not-sql.md).
