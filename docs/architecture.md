# Architecture

## Layers

| Layer | Schema | Contents | Rules |
|---|---|---|---|
| Landing | `BRONZE.LANDING` stage | Extracted legacy files, vendor drops, API payloads | Files are immutable once loaded |
| Bronze | `BRONZE` | Source records exactly as received, every column as text, plus `_BATCH_ID`, `_SOURCE_FILE`, `_SOURCE_ROW`, `_LOADED_AT` | Append-only by batch; a re-run replaces only its own batch |
| Silver | `SILVER` | Typed, deduplicated, conformed records; player identifier cross-reference; exceptions for stewards | Built only from a batch that passed reconciliation |
| Gold | `GOLD_STAGING` (candidate), `GOLD` (published) | Consumer-ready tables for reports, models, and applications, plus `RELEASE` and `DATA_FRESHNESS` | Published as one release by schema swap, only when no ERROR data quality check failed |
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
    AF->>SF: build SILVER, build GOLD_STAGING (candidate)
    AF->>SF: run data quality checks on the candidate
    AF->>MS: legacy report aggregates
    AF->>SF: candidate aggregates (report parity)
    alt blocking check failed or unapproved parity mismatch
      AF-->>AF: fail, alert, current GOLD release stays live
    else all gates passed
      AF->>SF: write RELEASE, grant read access, SWAP GOLD_STAGING WITH GOLD (atomic)
    end
  end
  Note over AF,SF: The API's next database query confirms the new GOLD.RELEASE id and clears its cache
```

`bbdp/catalog.py` is the single description of the legacy tables.  The SQL Server DDL, the extract, the bronze DDL (generated into `V002`), the `COPY` column lists, and the reconciliation queries are all derived from it, and a test fails if the committed migration drifts from the catalog.

## Cutover approach

Each legacy report has a gold rebuild and a parity specification (`bbdp/parity.py`).  Every release must pass three gates, in order, before it is published:

1. source-to-bronze reconciliation matches for the batch,
2. no blocking data quality check fails on the candidate, and
3. every legacy report agrees with its rebuild in the candidate, within tolerance.

Parity is checked against `GOLD_STAGING`, not after publication, so a release that disagrees with the legacy system never reaches consumers.  A deliberate difference, such as a corrected legacy defect, must be approved in `ACCEPTED_DIFFERENCES` (with a reason, an approver, and a date, through code review); it is then recorded as `ACCEPTED` with its reason rather than blocking.  Roster refreshes skip parity: they clone the live release, which already passed it, and change only `CURRENT_ROSTERS`, which has no legacy report.

Downstream reports, models, and applications still move from a SQL Server view to the gold table one at a time, once their owners have reviewed the parity history in `OPS.PARITY_RESULTS`, and each cutover is reversible by pointing the consumer back.

## Publishing a release

Gold is published as one release, never table by table ([decision 0003](decisions/0003-atomic-gold-releases.md)):

1. A build starts by dropping `GOLD_STAGING.RELEASE`, which marks the schema as an incomplete candidate.
2. Every gold table is rebuilt in `GOLD_STAGING`; every data quality check and the legacy report parity checks run against it.
3. If every gate passed, the publish step confirms that every gold table is present, drops any table the SQL no longer builds, writes `DATA_FRESHNESS` and finally `RELEASE` (the release id is the batch id), and grants read access to the candidate.
4. `ALTER SCHEMA GOLD_STAGING SWAP WITH GOLD` exchanges the two schemas in one metadata operation.  The step then confirms that `GOLD.RELEASE` names the new release and removes read access from the replaced release.
5. The replaced release stays in `GOLD_STAGING` until the next build starts, so `rollback-gold` can swap it back.  Rollback is refused once a newer build has begun, because the schema no longer holds a complete release.

The daily roster refresh publishes the same way: it clones the live release into `GOLD_STAGING` (zero-copy), rebuilds `CURRENT_ROSTERS`, runs the checks, and swaps.  Both DAGs use the single-slot `gold_release` Airflow pool, so two releases are never built at the same time.

## Legacy seed load

The legacy SQL Server database is seeded from public data (`python -m bbdp.legacy load`).  The load is all or nothing: every file is checked for existence, columns, and valid values before any statement runs; each file is loaded into a temporary staging table and its row count verified; then all targets are truncated and reloaded from staging inside one explicit transaction with `XACT_ABORT ON`, with row counts verified before commit.  Any failure rolls back, and the legacy tables keep their previous contents.

## Baseball conventions in gold

* **Innings pitched.**  `IP_OUTS` (outs recorded) is the exact value and is used for every calculation: ERA is `27 × ER / IP_OUTS`, WHIP is `3 × (BB + H) / IP_OUTS`, and K/9 and BB/9 follow the same pattern.  `INNINGS_PITCHED` is the familiar display value in baseball notation, where the digit after the point counts outs rather than tenths (18 outs = 6.0, 19 = 6.1, 20 = 6.2, 21 = 7.0).  It sorts correctly but must not be summed or averaged; career totals are computed from summed outs.  The web app formats innings from outs.
* **Rates** are computed from counting stats and rounded to three decimals (`.312`); career rates come from career totals, never from averaging season rates.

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
* The API connects as a key-pair service user with a role that can read `GOLD` (except scouting) and `OPS`, on its own X-Small warehouse with a two-minute statement timeout and 60-second auto-suspend.  A second connection with the scouting role serves only users with the `scouting` role (see Access control below).
* Slow-changing queries are cached in the API for up to five minutes, and Snowflake's result cache serves repeated identical queries without warehouse time.  The cache never crosses releases: cache keys carry the live release id; every query that reaches Snowflake (a cache miss or an uncached query) first confirms `GOLD.RELEASE` (at most once a second) and clears the cache if a new release went live; and requests answered entirely from cache re-check at least every 10 seconds (`RELEASE_CHECK_MS`).  Every response carries an `X-Gold-Release` header, and the web app reloads the data on screen when it changes, so a page never shows two releases side by side.  A response can lag a publish by at most about a second when it queries the database, or 10 seconds when it is served entirely from cache.

## Access control

See [decision 0010](decisions/0010-authentication-roles-and-scouting-separation.md).

| Layer | Control |
|---|---|
| Network | Every Compose port is published on `127.0.0.1` only.  In Azure, the API has internal ingress and the web app sits behind the platform's sign-in. |
| Authentication | OpenID Connect access tokens, verified by the API (signature, issuer, audience, expiry).  `/api/health` is the only unauthenticated route and returns nothing but `{"status":"ok"}`. |
| Roles | `viewer`: statistics, standings, rosters, leaders.  `scouting`: scouting reports and future-value grades.  `ops`: data health and `/api/ops/*`.  `assistant`: the AI assistant.  Enforced on REST routes, GraphQL fields, and assistant tools; the web app hides what the user cannot open. |
| Scouting in Snowflake | Scouting reports live in the `SCOUTING` schema, and `GOLD.SCOUTING_LATEST` is granted only to `BASEBALL_SCOUTING_READER`.  The API's general connection (`BASEBALL_APP_READER`) cannot read scouting; a second connection with the scouting role serves only users with the `scouting` role.  Analysts do not inherit the scouting role. |
| Audit | Structured `audit` events on standard output: `auth_failed`, `access_denied`, `scouting_read`, `ops_read`, `assistant_question`.  The request log records the user on every request. |
| Local development | `AUTH_MODE=none` (all roles) is refused unless the API listens on localhost or its port is published on localhost only. |

## AI assistant

The assistant answers questions by calling tools that wrap the repository's read-only queries (`app/api/src/assistant/tools.ts`).  It cannot write SQL or change data, every tool input is validated, tool use is capped per question, and each answer lists the lookups behind it.  Scouting data is labeled synthetic in the system prompt.  See [decision 0007](decisions/0007-ai-assistant-uses-tools-not-sql.md).
