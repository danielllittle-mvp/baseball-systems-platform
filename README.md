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
| Application | Node.js/TypeScript API (REST and GraphQL with DataLoader batching) reading Snowflake gold with a read-only role and a response cache, React/TypeScript front end with Tailwind CSS and D3 visualizations, including a side-by-side [player comparison](docs/screenshots/compare.png) for batting and pitching |
| Access control | OpenID Connect sign-in verified by the API, four roles (viewer, scouting, ops, assistant) enforced on REST, GraphQL, and assistant tools, scouting separated in Snowflake by role, structured audit events, and localhost-only port bindings for local use |
| AI feature | Claude tool use over the API's own validated, read-only queries; every lookup is shown with the answer |
| Engineering practice | About 200 automated tests, CI for every layer, containers, and architecture decision records |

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

Detail: [docs/architecture.md](docs/architecture.md).  Also: [installation](docs/installation.md), [application features](docs/features.md), [testing](docs/testing.md), [migration playbook](docs/migration-playbook.md), [runbook](docs/runbook.md), [Snowflake operations](docs/snowflake-operations.md), [Azure deployment](docs/deploy-azure.md), [AI-assisted development](docs/ai-assisted-development.md), and [design decisions](docs/decisions).  To maintain or extend the platform, start with [CONTRIBUTING.md](CONTRIBUTING.md): standards, branching and pull requests, migrations, baseball conventions, and a walkthrough of adding a statistic.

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
scripts/               Public data download and the installation smoke test
tests/                 Pipeline tests; SQL end-to-end tests run on Snowflake
docs/                  Architecture, runbook, Snowflake operations, deployment, decisions
```

## Installation

Requirements: Python 3.11 to 3.13 (3.12 recommended), Node.js 20 or 22, Docker with Compose v2, make, and a Snowflake account (a trial is sufficient).  The full procedure, with installation from GitHub or a ZIP archive, prerequisites, Snowflake key-pair setup, expected output, and troubleshooting, is in [docs/installation.md](docs/installation.md).

```bash
make doctor            # checks prerequisites for this platform (Python, build tools, Node, Docker, ports, .env)
make venv && source .venv/bin/activate
make setup             # Python packages at the tested versions in constraints.txt; npm ci for the API and web app
make data              # public data (about 46 MB), then validation of every seed file
make test              # no credentials needed

cp .env.example .env   # then set MSSQL_SA_PASSWORD and the Snowflake settings (docs/installation.md, steps 6 and 7)
make platform-up       # SQL Server and Airflow (http://localhost:8081), in the background
make legacy            # legacy database, reporting views, and an all-or-nothing seed load
make snowflake-account snowflake-migrate
make vendor-feed       # today's player identifier feed
make rosters           # today's 40-man rosters for every club; the first release's checks expect them
make pipeline          # first gold release: build, data quality and parity gates, atomic publish
make app-up            # API and web app at http://localhost:8080, in the background
make smoke             # PASS, FAIL, or SKIP for each layer
```

Load rosters before the first `make pipeline`: each release records its inputs, and the roster checks block a release that is missing a club's roster.  Without network access to the MLB Stats API, set `ROSTER_EXPECTED_TEAM_IDS=none` in `.env` to publish a release that deliberately carries no current rosters.  `make ps` shows the containers, `make platform-down` and `make app-down` stop them, and [docs/installation.md](docs/installation.md#starting-stopping-and-restarting-the-containers) explains what each command keeps.

The first five commands were verified from a clean clone on Python 3.11, 3.12, and 3.13 with Node.js 22, and CI runs the Python suite on all three versions.  The Snowflake CI job needs three repository secrets, described in [docs/installation.md](docs/installation.md#continuous-integration-with-snowflake).  The Airflow DAGs run the pipeline steps on a schedule; operating procedures are in [docs/runbook.md](docs/runbook.md).

## Configuration

| Setting | Purpose |
|---|---|
| `SNOWFLAKE_APP_USER`, `SNOWFLAKE_APP_PRIVATE_KEY_PATH` | The API's service user (key pair) with the read-only `BASEBALL_APP_READER` role on the `BASEBALL_APP_WH` warehouse |
| `AUTH_MODE`, `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URI` | `oidc` requires sign-in tokens from your identity provider; `none` (local only) is refused unless the API is bound to localhost.  See [decision 0010](docs/decisions/0010-authentication-roles-and-scouting-separation.md). |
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

[docs/testing.md](docs/testing.md) maps the principal risks (failed loads, failed publication, parity, late or bad vendor files, caching, outages) to the tests that cover them.  So that every pull request can test the API without credentials, the API tests replay recorded query results from `app/api/test/recordings`.  A query with no recording fails the test, which catches any changed SQL; `npm run test:record` refreshes the recordings from Snowflake.

## Data and licensing

Lahman Baseball Database (CC BY-SA 3.0) and the Chadwick Bureau register (ODC-BY).  This project is not affiliated with Major League Baseball or any club.  Scouting reports are synthetic demonstration data.  The screenshots show 2022 to 2025 fixture data.
