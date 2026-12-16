# Architecture

## Layers

| Layer | Schema | Contents | Rules |
|---|---|---|---|
| Landing | `BRONZE.LANDING` stage | Extracted legacy files, vendor drops, API payloads | Files are immutable once loaded |
| Bronze | `BRONZE` | Source records exactly as received, every column as text, plus `_BATCH_ID`, `_SOURCE_FILE`, `_SOURCE_ROW`, `_LOADED_AT` | Append-only by batch; a re-run replaces only its own batch |
| Silver | `SILVER` | Typed, conformed records, one valid row per natural key; player identifier cross-reference; quarantined records (`RECORD_EXCEPTIONS`) and identifier exceptions for stewards | Built only from a batch that passed reconciliation; unknown values stay NULL |
| Gold | `GOLD_STAGING` (candidate), `GOLD` (published) | Consumer-ready tables for reports, models, and applications, plus `RELEASE`, `RELEASE_INPUTS` and `DATA_FRESHNESS` | Published as one release by schema swap, only when no ERROR data quality check failed |
| Operations | `OPS` | Pipeline and step runs, reconciliation, parity, data quality, feed arrivals, schema history | Written by every run; read by the data health page |

Keeping every bronze column as text means a malformed source value can never fail a load.  Silver applies types with `TRY_CAST`, and a generated data quality check per legacy table counts any numeric value that failed to convert, so the problem is reported with its batch instead of becoming a silent NULL.

### Record policy and unknown values

Before the silver SQL runs, a staging step generated from the catalog (`bbdp/record_policy.py`) applies an explicit policy to each legacy table ([decision 0013](decisions/0013-record-policy-and-unknown-values.md)).  Exact repeats of a record collapse to one row and are counted.  A natural key delivered with different values is quarantined in `SILVER.RECORD_EXCEPTIONS`, with every version's source row, and left out of silver; it blocks the release rather than being resolved by picking one.  A record with a missing or non-numeric key part is quarantined the same way.  Corrections arriving in a later batch need no special handling: bronze is append-only by batch, so every delivered version remains queryable.

A statistic the source did not record is NULL in silver, not zero.  Where a statistic's definition needs a default, gold applies it per metric and says so in the SQL: plate appearances and on-base percentage count unrecorded hit by pitch, sacrifice flies and sacrifice hits as zero, as the legacy reports do; every other statistic stays NULL when unknown.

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
2. no blocking data quality check fails on the candidate, including the baseball business rules, and
3. every legacy report agrees with its rebuild in the candidate, within tolerance: in total, for each season and team-season, and for each player-season in the three most recent seasons and every multi-stint player-season.

Parity and correctness are validated separately ([decision 0011](decisions/0011-parity-is-not-correctness.md)).  Parity shows that the migration reproduces the legacy numbers; it cannot catch a defect that both systems share, and totals alone can hide offsetting errors.  The business-rule checks in `bbdp/dq/checks.yml` verify the gold tables against the definitions of the statistics, independently of the legacy reports.

Parity is checked against `GOLD_STAGING`, not after publication, so a release that disagrees with the legacy system never reaches consumers.  A deliberate difference, such as a corrected legacy defect, must be approved in `ACCEPTED_DIFFERENCES` (with a reason, an approver, and a date, through code review); it is then recorded as `ACCEPTED` with its reason rather than blocking.  Roster refreshes skip parity: they clone the live release, which already passed it, and change only the roster data (`CURRENT_ROSTERS` and the current-team columns of `DIM_PLAYER`), which has no legacy report.  They run only the checks marked for roster releases, which read the candidate alone.

Downstream reports, models, and applications still move from a SQL Server view to the gold table one at a time, once their owners have reviewed the parity history in `OPS.PARITY_RESULTS`, and each cutover is reversible by pointing the consumer back.

## Publishing a release

Gold is published as one release, never table by table ([decision 0003](decisions/0003-atomic-gold-releases.md)):

1. A build starts by dropping `GOLD_STAGING.RELEASE`, which marks the schema as an incomplete candidate.
2. Every gold table is rebuilt in `GOLD_STAGING`; every data quality check and the legacy report parity checks run against it.
3. If every gate passed, the publish step settles any earlier publication whose outcome was never recorded, confirms that every gold table is present, drops any table the SQL no longer builds, writes `DATA_FRESHNESS` and finally `RELEASE`, records the release as `PREPARED` in `OPS.RELEASE_HISTORY` and its inputs in `OPS.RELEASE_INPUTS`, and grants read access to the candidate.
4. `ALTER SCHEMA GOLD_STAGING SWAP WITH GOLD` exchanges the two schemas in one metadata operation.  The step then reads `GOLD.RELEASE` to establish which release is live (also when the swap reported an error), revokes read access on `GOLD_STAGING` and verifies the revocation, and records the outcome: `PUBLISHED`, with the previous release `SUPERSEDED`, or `FAILED`.
5. The replaced release stays in `GOLD_STAGING` until the next build starts, so `rollback-gold` can swap it back.  Rollback is allowed only to the release the history records as live immediately before the current one; it is refused for a release whose publication failed, for one already rolled back, and once a newer build has begun.

### Identifiers and inputs

Four identifiers are kept apart ([decision 0012](decisions/0012-release-inputs-and-identifiers.md)).  `SOURCE_BATCH_ID` names a source extraction or delivery; a legacy batch id is the moment of extraction, never a past date.  `TRANSFORMATION_RUN_ID` names one execution of the build.  `RELEASE_ID` names one publication and is never reused.  `RESTORED_FROM_RELEASE_ID` links a restoration to the release whose inputs it rebuilt.

Before the gold SQL runs, the build records its exact inputs in `GOLD_STAGING.RELEASE_INPUTS`: the legacy batch, the vendor register file, the roster snapshot of every expected club (or `MISSING`), and a fingerprint of the franchise mapping.  The SQL reads its inputs from there rather than choosing "the latest" itself, so the release holds exactly what its transformations used.  The table is published with the release and copied to `OPS.RELEASE_INPUTS`, which outlives the schema swaps.  `restore-release` rebuilds a past release from those recorded inputs (bronze keeps every batch) and publishes it as a new release with the original source lineage; it is refused if any input is no longer in bronze exactly.  Expected roster coverage is configuration (`ROSTER_EXPECTED_TEAM_IDS`, `ROSTER_EXPECTED_TYPES`), so a partial or historical load can state what it expects, and the roster checks block a release with a missing club, an empty roster or duplicate memberships.

### Roster releases

The daily roster refresh publishes the same way: it clones the live release into `GOLD_STAGING` (zero-copy, including `DATA_FRESHNESS` and `RELEASE_INPUTS`), replaces the roster inputs with the newest snapshot of each club, rebuilds the roster data, runs the roster checks, and swaps.  The roster SQL resolves players and franchises through the candidate's own `DIM_PLAYER` and `FRANCHISES`, never through `SILVER`, which may already hold a newer build that failed its gates; rosters therefore always reference players in the release they are published with.

### Lineage

`DATA_FRESHNESS` describes lineage rather than one timestamp per table.  It has one row per table and source, marked `DIRECT` when the table's own SQL reads the source and `UPSTREAM` when the source arrives through another gold table of the same release, which `VIA` names (current rosters depend on player identity, franchises and team seasons; career totals on season totals).  The dependencies are a small catalog in `bbdp/transform.py`, checked against the SQL by a test.  Each row carries the contributing batches, the oldest and newest dates the inputs describe, when they were extracted, the expected, received and outstanding input counts with a completion status (30 club rosters from three different dates is visible as such, not as one date), when the table was built, and the release that published it; the publication time comes from `OPS.RELEASE_HISTORY`.  A table republished by a roster release without being rebuilt keeps its source batch and dates, so an analyst can tell a refresh from a republication.  Both DAGs use the single-slot `gold_release` Airflow pool, so two releases are never built at the same time.

## Legacy seed load

The legacy SQL Server database is seeded from public data (`python -m bbdp.legacy load`).  The load is all or nothing: every file is checked for existence, columns, and valid values before any statement runs; each file is loaded into a temporary staging table and its row count verified; then all targets are truncated and reloaded from staging inside one explicit transaction with `XACT_ABORT ON`, with row counts verified before commit.  Any failure rolls back, and the legacy tables keep their previous contents.

## Baseball conventions in gold

* **Innings pitched.**  `IP_OUTS` (outs recorded) is the exact value and is used for every calculation: ERA is `27 × ER / IP_OUTS`, WHIP is `3 × (BB + H) / IP_OUTS`, and K/9 and BB/9 follow the same pattern.  `INNINGS_PITCHED` is the familiar display value in baseball notation, where the digit after the point counts outs rather than tenths (18 outs = 6.0, 19 = 6.1, 20 = 6.2, 21 = 7.0).  It sorts correctly but must not be summed or averaged; career totals are computed from summed outs.  The web app formats innings from outs.
* **Player teams.**  `DIM_PLAYER` keeps three team attributes, because they answer different questions.  `LAST_TEAM_ID` is the team of the player's most recent stint, from the stint order in batting and pitching: a player traded in his last season belongs to the team he finished with, whatever the games split.  `PRIMARY_TEAM_ID` is the team he appeared for most in that season.  `CURRENT_TEAM_ID` is current roster membership from the MLB Stats API, with `ROSTER_AS_OF_DATE`.
* **Leaderboards by team.**  A player's stints with the same team in one season (traded away and back) are combined before ranking, so he appears once, with his full total.  The legacy view ranks stints separately; the difference is approved in `bbdp/parity.py` and verified by business-rule checks.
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
* GraphQL resolves nested players and their season lines through per-request DataLoaders, so a 40-player roster costs one batched player lookup and a 50-player watchlist with batting and pitching seasons costs three queries, not 201.  Career totals and scouting are still read per player, so list queries should not request them for many players.
* The API connects as a key-pair service user with a role that can read `GOLD` (except scouting) and `OPS`, on its own X-Small warehouse with a two-minute statement timeout and 60-second auto-suspend.  A second connection with the scouting role serves only users with the `scouting` role (see Access control below).
* The player comparison (`/players/compare?a=…&b=…`) reads both profiles in one GraphQL request, which returns only the fields it shows and so never reads a scouting report, and both players' seasons from `/api/players/:id/seasons`.  The selection is kept in the URL, so a comparison can be shared.
* Slow-changing queries are cached in the API for up to five minutes, and Snowflake's result cache serves repeated identical queries without warehouse time.  The cache never crosses releases: cache keys carry the live release id; every query that reaches Snowflake (a cache miss or an uncached query) first confirms `GOLD.RELEASE` (at most once a second) and clears the cache if a new release went live; and requests answered entirely from cache re-check at least every 10 seconds (`RELEASE_CHECK_MS`).  Every response carries an `X-Gold-Release` header, and the web app reloads the data on screen when it changes, so a page never shows two releases side by side.  A response can lag a publish by at most about a second when it queries the database, or 10 seconds when it is served entirely from cache.  A response assembled from several queries (a player profile with career totals, a team roster with its leaders, a franchise history) confirms the live release immediately before and after its queries; if a publish happened in between, the read is repeated from the new release, and a second publish during the retry returns 503 with `Retry-After` rather than a mixed response.  Both confirmations must succeed: if either fails (a timeout, say), the read cannot be shown to come from one release, so it also returns 503 with `Retry-After` rather than a response certified with the release last observed.  The `X-Gold-Release` header of such a response names the release the whole response came from.  GraphQL and assistant responses carry the header too, and the web app reloads when it changes, but a single GraphQL query is not retried as a unit.

## Access control

See [decision 0010](decisions/0010-authentication-roles-and-scouting-separation.md).

| Layer | Control |
|---|---|
| Network | Every Compose port is published on `127.0.0.1` only.  In Azure, the API has internal ingress and the web app sits behind the platform's sign-in. |
| Authentication | OpenID Connect access tokens, verified by the API (signature, issuer, audience, expiry).  `/api/health` is the only unauthenticated route and returns nothing but `{"status":"ok"}`. |
| Roles | `viewer`: statistics, standings, rosters, leaders, movers.  `scouting`: scouting reports and future-value grades.  `ops`: data health and `/api/ops/*`.  `assistant`: the AI assistant.  Enforced on REST routes, GraphQL fields, and assistant tools; the web app hides what the user cannot open. |
| Scouting in Snowflake | Scouting reports live in the `SCOUTING` schema, and `GOLD.SCOUTING_LATEST` is granted only to `BASEBALL_SCOUTING_READER`.  The API's general connection (`BASEBALL_APP_READER`) cannot read scouting; a second connection with the scouting role serves only users with the `scouting` role.  Analysts do not inherit the scouting role. |
| Audit | Structured `audit` events on standard output: `auth_failed`, `access_denied`, `scouting_read`, `ops_read`, `assistant_question`.  The request log records the user on every request. |
| Local development | `AUTH_MODE=none` (all roles) is refused unless the API listens on localhost or its port is published on localhost only. |

## AI assistant

The assistant answers questions by calling tools that wrap the repository's read-only queries (`app/api/src/assistant/tools.ts`).  It cannot write SQL or change data, every tool input is validated, tool use is capped per question, and each answer lists the lookups behind it.  Scouting data is labeled synthetic in the system prompt.  See [decision 0007](decisions/0007-ai-assistant-uses-tools-not-sql.md).
