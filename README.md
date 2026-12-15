# Baseball Systems Platform

A working reference implementation of a baseball systems platform: a legacy SQL Server database migrated to Snowflake through bronze, silver, and gold layers, orchestrated by Airflow, guarded by reconciliation and data quality checks, and served to front office users from Snowflake through a TypeScript API (REST and GraphQL), a React application, and an AI assistant that answers questions from published data only.

It uses real public data: every MLB season from 1871 through 2025 (the Lahman Baseball Database) and a daily vendor feed of player identifiers (the Chadwick Bureau register).  Scouting reports are synthetic and labeled as such everywhere they appear.

![Season overview](docs/screenshots/overview.png)

## What it demonstrates

| Area | Implementation |
|---|---|
| SQL Server to Snowflake migration | Catalog-driven extract, `PUT`/`COPY INTO` bronze loads, source-to-target reconciliation by season, and legacy report parity checked against each candidate before it is published |
| Layered (medallion) architecture | Bronze keeps source records as received; silver types, deduplicates, and conforms; gold publishes consumer-ready tables |
| Identifier reconciliation | Club, MLBAM, FanGraphs, Baseball-Reference, and Retrosheet ids matched one-to-one; conflicting or ambiguous matches are quarantined for data stewards rather than published |
| Data quality | Nineteen SQL checks (completeness, validity, referential integrity, uniqueness, volume); ERROR checks block publishing, WARN checks alert |
| Atomic releases | Gold is built and checked as a complete candidate in `GOLD_STAGING`, then published with a single schema swap, so consumers see the previous release or the new one, never a mix; the previous release is kept for a one-command rollback |
| Orchestration | Airflow DAGs with retries and backoff, idempotent re-runs and backfills by batch, a reschedule-mode sensor for late vendor files, quarantine of invalid files, and failure alerts |
| Snowflake operations | Least-privilege role hierarchy, future grants, managed-access schemas, workload-sized warehouses with auto-suspend and timeouts (including a separate, short-timeout warehouse for application reads), a resource monitor, and query-tuning and cost queries |
| Infrastructure as code | Account objects and versioned schema migrations applied by script, with checksums that refuse edits to applied migrations |
| Application | Node.js/TypeScript API (REST and GraphQL with DataLoader batching) reading Snowflake gold with a read-only role and a response cache, React/TypeScript front end with Tailwind CSS and D3 visualizations |
| AI feature | Claude tool use over the API's own validated, read-only queries; every lookup is shown with the answer |
| Engineering practice | About 80 automated tests, CI for every layer, containers, and architecture decision records |

## Architecture

```mermaid
flowchart LR
  subgraph Sources
    MS[(SQL Server<br/>legacy BaseballOps)]
    VF[/Vendor id feed<br/>daily CSV/]
    API[MLB Stats API<br/>JSON]
  end
  subgraph Snowflake
    B[BRONZE<br/>raw, append-only]
    S[SILVER<br/>typed, conformed,<br/>id cross-reference]
    GS[GOLD_STAGING]
    G[GOLD<br/>published]
    O[(OPS<br/>runs, DQ,<br/>reconciliation)]
  end
  MS -- extract --> B
  VF -- validate / quarantine --> B
  API --> B
  B -- reconcile gate --> S --> GS -- DQ gate, atomic swap --> G
  G --> APP[TypeScript API<br/>REST + GraphQL]
  O --> APP
  APP --> WEB[React app]
  APP --> AI[AI assistant<br/>tool use]
  MS -. parity gate .- GS
```

Detail: [docs/architecture.md](docs/architecture.md).  Also: [migration playbook](docs/migration-playbook.md), [runbook](docs/runbook.md), [Snowflake operations](docs/snowflake-operations.md), [Azure deployment](docs/deploy-azure.md), [AI-assisted development](docs/ai-assisted-development.md), and [design decisions](docs/decisions).

## Repository layout

```
bbdp/                  Python pipeline package (extract, load, reconcile, transform, data quality, feeds)
dags/                  Airflow DAGs
legacy_sqlserver/      Legacy reporting views (T-SQL) used for parity checks
snowflake/account/     Account objects: roles, warehouses, resource monitor, database
snowflake/migrations/  Versioned schema migrations (V001...)
snowflake/transform/   SILVER and GOLD SQL, run in file order
snowflake/ops/         Cost monitoring, query tuning, and access review queries
app/api/               TypeScript API: REST, GraphQL, AI assistant
app/web/               React + TypeScript + Tailwind + D3 front end
scripts/               Public data download
tests/                 Pipeline tests; SQL end-to-end tests run on Snowflake
docs/                  Architecture, runbook, Snowflake operations, deployment, decisions
```

## Running the platform

1. Copy `.env.example` to `.env` and fill in Snowflake and SQL Server settings.  Key-pair authentication is preferred.
2. `make platform-up` starts SQL Server and Airflow (http://localhost:8081).
3. `make legacy` creates the legacy database and its reporting views, then loads it all or nothing: every seed file is validated first, staged, and swapped in within one transaction.
4. `make snowflake-account` (ACCOUNTADMIN) creates roles, warehouses, the resource monitor, and the database.
5. `make snowflake-migrate` applies the versioned schema migrations.
6. `make vendor-feed`, then `make pipeline`: load the identifier feed, then extract, load, reconcile, build a candidate, check data quality and legacy report parity, and publish it as a release.  `make rollback-gold` restores the previous release.
7. `make app-up` starts the API (reading Snowflake gold with the read-only service user) and the web app at http://localhost:8080.  To run them outside containers: `cd app/api && npm run dev` and `cd app/web && npm run dev` (http://localhost:5173).

The Airflow DAGs run the same steps on a schedule.  Operating procedures: [docs/runbook.md](docs/runbook.md).

## Configuration

| Setting | Purpose |
|---|---|
| `SNOWFLAKE_APP_USER`, `SNOWFLAKE_APP_PRIVATE_KEY_PATH` | The API's service user (key pair) with the read-only `BASEBALL_APP_READER` role on the `BASEBALL_APP_WH` warehouse |
| `HOME_FRANCHISE_ID` | Optional default club for the application.  Any franchise id from `/api/franchises`; viewers can also choose a club in the header. |
| `ANTHROPIC_API_KEY` | Optional.  Enables the AI assistant; without it the rest of the application is unaffected. |
| `ALERT_SLACK_WEBHOOK_URL` | Optional.  Pipeline and data quality alerts; alerts are always logged. |

## Testing

```bash
make test             # no credentials: Python unit tests, API tests on recorded results, web tests
make test-snowflake   # on Snowflake: SQL end to end, then the API tests against published gold
make lint
```

SQL is tested where it runs.  `make test-snowflake` (and the CI job of the same purpose) creates a transient Snowflake database, applies the migrations, loads real 2022 to 2025 fixture data through the production `PUT`/`COPY` code, runs every silver and gold SQL file and every data quality check, and drops the database.  It then runs the API test suite live against published gold.

So that every pull request can test the API without credentials, the API tests replay recorded query results from `app/api/test/recordings`.  A query with no recording fails the test, which catches any changed SQL; `npm run test:record` refreshes the recordings from Snowflake.

## Data and licensing

Lahman Baseball Database (CC BY-SA 3.0) and the Chadwick Bureau register (ODC-BY).  This project is not affiliated with Major League Baseball or any club.  Scouting reports are synthetic demonstration data.  The screenshots show 2022 to 2025 fixture data.
