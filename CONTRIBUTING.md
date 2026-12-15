# Contributing

This guide is for engineers who maintain and extend the platform.  It sets out how the repository is organized, the standards every change is held to, how changes are reviewed and merged, and the baseball conventions the data and the application rely on.  It ends with a complete walkthrough of adding a statistic, from the source system to the user interface.

Read [docs/architecture.md](docs/architecture.md) first for how the parts fit together, and [docs/installation.md](docs/installation.md) to set up a working environment.  Significant design choices are recorded in [docs/decisions](docs/decisions); read the ones that touch the area you are changing before changing it.

## Principles

* **Correctness before convenience.**  A value the source did not record is unknown, not zero.  A release is published whole or not at all.  A check that fails blocks the release rather than being bypassed.
* **One source of truth per concern.**  The legacy table catalog (`bbdp/catalog.py`) drives SQL Server DDL, extracts, bronze loads, record policy and reconciliation; statistic definitions live once per layer; documentation states what the code does and is tested against it.
* **Every change is reviewed, tested and documented.**  No change reaches `main` without a pull request, passing checks, and the documentation that describes it.
* **Security by default.**  Secrets never enter the repository, scouting data is restricted, and the platform is club-neutral: code and documentation do not name a particular club, and club identifiers appear only in data (fixtures and recorded query results) and in configuration (`HOME_FRANCHISE_ID`).  Tests and examples may cite players from the public fixture data.

## Repository structure and responsibilities

| Path | Responsibility | Language |
|---|---|---|
| `bbdp/` | The pipeline package: catalog, extract, bronze load, record policy, reconciliation, transformation and releases, data quality, parity, vendor and MLB feeds, run logging | Python |
| `bbdp/dq/checks.yml` | Every data quality check, with its layer, severity and threshold | YAML with SQL |
| `dags/` | Airflow DAGs that schedule the pipeline commands; no business logic | Python |
| `legacy_sqlserver/` | The legacy reporting views used for parity | T-SQL |
| `snowflake/account/` | Account objects (roles, warehouses, resource monitor, database), idempotent | SQL |
| `snowflake/migrations/` | Versioned, immutable schema migrations for BRONZE, SILVER, OPS and grants | SQL |
| `snowflake/transform/` | SILVER and GOLD transformations, run in file order on every build | SQL |
| `snowflake/ops/` | Cost, query tuning and access review queries | SQL |
| `app/api/` | The API: REST, GraphQL, AI assistant, authentication and roles, release consistency | TypeScript (Node.js) |
| `app/web/` | The web application | TypeScript, React, Tailwind CSS, D3 |
| `deploy/azure/` | Azure deployment scripts and templates | Bash, YAML |
| `scripts/` | Data download, environment doctor, smoke test | Python |
| `tests/` | Pipeline tests; Snowflake end-to-end tests; documentation and deployment checks | Python |
| `docs/` | Architecture, installation, runbook, operations, deployment, features, testing, decisions | Markdown |

Data flows in one direction: SQL Server and the feeds load BRONZE as received; SILVER types, deduplicates and conforms; GOLD publishes consumer-ready tables as one release; the API reads only GOLD and OPS; the web application reads only the API.  A change belongs in the lowest layer where it can be expressed once.  A statistic is defined in GOLD, not computed separately in the API and the web application; a display convention, such as rounding, belongs in the web application.

## Coding standards and naming conventions

### General

* Write for the next maintainer: clear names, small functions, and a comment wherever the reason for the code is not evident from the code itself.  Comments explain why, not what.
* Prefer plain SQL and Python over frameworks ([decision 0008](docs/decisions/0008-plain-sql-and-python-over-a-framework.md)).
* Do not add a dependency without a clear need.  Pin Python versions in `constraints.txt` and commit `package-lock.json` changes.
* Never weaken a test, a check or a type to make a change pass.

### Python (`bbdp`, `dags`, `scripts`, `tests`)

* Python 3.11 to 3.13; `from __future__ import annotations` and type hints on public functions.
* `ruff check` and `ruff format` with the settings in `pyproject.toml` (line length 120; rules E, F, W, I, B, UP and S).
* Modules, functions and variables in `snake_case`; classes in `PascalCase`; constants in `UPPER_CASE`.
* SQL built in Python uses catalog identifiers only; values are always bound, never formatted into SQL.
* Pipeline steps are idempotent for their batch: rerunning a step for the same batch replaces its own output.

### SQL (`snowflake/`, `bbdp/dq/checks.yml`)

* Keywords and identifiers in upper case; one clause per line in longer statements.
* Schemas by layer: `BRONZE`, `SILVER`, `GOLD`, `GOLD_STAGING`, `OPS`, `SCOUTING`.  Transformation SQL writes GOLD through the `{{gold}}` placeholder, which resolves to `GOLD_STAGING` during a build; never write to `GOLD` directly.
* BRONZE keeps source column names and holds every value as text.  SILVER converts with `TRY_CAST`, so a bad value becomes NULL and is caught by data quality checks instead of failing the load.  GOLD column names are spelled out (`HOME_RUNS`, `STOLEN_BASES`, `IP_OUTS`), not abbreviated.
* Never use `COALESCE(x, 0)` on a statistic unless a documented definition requires it (see [Baseball statistical conventions](#baseball-statistical-conventions)).
* Transformation files are named `NNN_description.sql` and run in file order within their layer.

### TypeScript (`app/api`, `app/web`)

* `strict` and `noUncheckedIndexedAccess` are on in both projects; do not disable them or use `any` to work around them.  ESLint's recommended rules apply to the API.
* Variables and functions in `camelCase`; types, interfaces and React components in `PascalCase`; component files are named after the component (`PlayerPage.tsx`).
* The API returns Snowflake's `UPPER_SNAKE` columns as `camelCase` JSON (`app/api/src/db/normalize.ts`), so `HOME_RUNS` is `homeRuns` in every response and type.
* The API validates every input with `zod` (`app/api/src/validation.ts`) and never builds SQL from request values.
* Statistics are typed `number | null`: null means not recorded, and the user interface shows it as a dash.

## Branching, commits and pull requests

* `main` is always releasable.  Work on a short-lived branch from the latest `main`:

  | Kind of change | Branch name |
  |---|---|
  | A feature from the backlog | `feature/BSP-<number>-<short-name>`, for example `feature/BSP-106-csv-export` |
  | A defect or review finding | `fix/<short-name>` |
  | Documentation only | `docs/<short-name>` |

* Commit messages have an imperative subject line of about 70 characters or fewer that names the change and any reference (`Add CSV export (BSP-106)`, `Count roster pitching games and starts from the pitching record (SR-002)`), a blank line, and a body that explains what was wrong or needed, what changed, and how it was tested.
* Open a pull request against `main`.  Its description states the purpose, the change, the tests, any operational impact (a migration to apply, a setting to add, a release to publish), and links to the backlog item or review finding.
* Every check in the CI workflow must pass.  The Snowflake job runs on pull requests from branches of this repository; a change to SQL is not ready until it passes.
* At least one other engineer reviews the pull request.  The reviewer confirms the change is correct, tested, documented and within the conventions here; the author resolves every comment.
* Merge with a merge commit (GitHub's "Create a merge commit"), which keeps each feature's history together on `main`.  Delete the branch afterwards.
* Do not push directly to `main`, and do not rewrite history that others may have pulled.  Correct a mistake with a new commit.

## Database migration standards

Schema changes to BRONZE, SILVER staging, OPS, scouting and grants are made by versioned migrations; GOLD tables are rebuilt by the transformation SQL on every build and are not migrated.

* **Naming.**  `snowflake/migrations/V<NNN>__<description>.sql`, with the next unused three-digit version and a lower-case description (`V011__add_new_stat.sql`).  The migration runner rejects any other name.
* **Immutable once applied.**  Each applied migration is recorded in `OPS.SCHEMA_HISTORY` with its SHA-256 checksum, and editing an applied migration is refused.  Correct a mistake with a new migration.
* **Idempotent and additive.**  Use `CREATE ... IF NOT EXISTS` and `ADD COLUMN IF NOT EXISTS`.  Prefer additive changes; a column that consumers or later pipeline steps read is not dropped or renamed in the same release that stops writing it.
* **Grants.**  Schemas use managed access.  Grant new objects in the migration (or rely on the existing future grants), and check that each role sees exactly what it should ([docs/snowflake-operations.md](docs/snowflake-operations.md)).
* **Account objects** (`snowflake/account/A<NNN>__*.sql`) are idempotent and applied as `ACCOUNTADMIN` with `python -m bbdp.migrate account`.
* **Generated BRONZE DDL.**  `V002__bronze_legacy_tables.sql` is generated from the catalog by `python -m bbdp.ddl_gen`, and a test fails if they disagree.  A source column added to the catalog later is listed in the table's `added_columns` with the migration that adds it, so V002 stays exactly as applied; the walkthrough below shows this.
* **Applying.**  `python -m bbdp.migrate status` lists pending migrations; `python -m bbdp.migrate up` applies them.  Note the migration in the pull request, and in the runbook's upgrade notes if it needs an operator action.

## Baseball statistical conventions

These conventions are relied on throughout the data and the application.  A change that departs from one needs a decision record.

| Convention | Rule |
|---|---|
| Unknown is not zero | A statistic the source did not record is NULL in SILVER and GOLD and a dash in the application; it is never shown or summed as zero ([decision 0013](docs/decisions/0013-record-policy-and-unknown-values.md)).  The one exception is the legacy definition of plate appearances and on-base percentage, which count unrecorded hit by pitch, sacrifice flies and sacrifice hits as zero; it is documented where it is computed. |
| Innings pitched | Stored as outs recorded (`IP_OUTS`).  Baseball notation (`194.2`, where the digit after the point counts outs) is for display only; every rate is computed from outs, never from the notation. |
| Rates | Computed from counting statistics in GOLD, for example ERA as 27 × ER ÷ outs and WHIP as 3 × (BB + H) ÷ outs.  Rates are rounded only for display: AVG, OBP, SLG, OPS and ISO to three decimals without a leading zero (`.274`); ERA, WHIP and K/BB to two decimals; K/9 and BB/9 to one decimal; percentages to one decimal (`9.5%`). |
| Seasons and stints | A player-season combines all of a season's stints; `TEAMS` lists the teams in stint order (`A/B`), and the last team is the final stint's. |
| Participation by domain | Batting games, pitching games and pitching starts are counted within their own domain, never from overall appearances; a two-way player, or a position player who pitched, appears in both batting and pitching views. |
| Season age | A player's age on June 30 of the season. |
| Qualification and ranking | Leaderboards rank players who meet a qualification threshold (by default 502 plate appearances or 162 innings, about 3.1 plate appearances and 1 inning per team game over 162 games).  Ties share a rank (1, 2, 2, 4). |
| Better and worse | Lower is better for ERA, WHIP and a hitter's strikeout rate; changes are shown with a true minus sign (−0.007). |
| Identifiers | The legacy `playerID` is the platform's player key.  Identifiers from other providers are matched one-to-one; conflicting or ambiguous matches are quarantined, not published ([decision 0004](docs/decisions/0004-player-id-reconciliation-policy.md)). |
| Scouting | Scouting reports are synthetic, restricted to the scouting role, and never exported. |

## Testing requirements

* Every change includes tests that fail without it and pass with it.  A defect fix starts with a test that reproduces the defect.
* Before opening a pull request, run `make lint` and `make test`.  Both must pass.
* SQL changes are tested on Snowflake: add or extend a test in `tests/test_transforms_snowflake.py` and run `make test-snowflake` (or rely on the CI job).  The fixtures are real Lahman and Chadwick records for 2022 to 2025 (`tests/fixtures`); assert on known values from them.
* API tests replay recorded query results from `app/api/test/recordings`, so they run without credentials.  A query with no recording fails, which catches any changed SQL.  When a query or its result changes, refresh the recordings from a published release with `cd app/api && npm run test:record`, and review the recording diff as part of the pull request.
* A user interface change includes a component test (`app/web/src/__tests__`) and, for a visible change, a look at the page at desktop and phone widths.
* Unit tests never reach the network or a live service.
* [docs/testing.md](docs/testing.md) describes each suite and maps the principal risks to the tests that cover them.

## Documentation requirements

* Update the documentation in the same pull request as the change.  Documentation is reviewed like code.
* A user-visible feature gets a section in [docs/features.md](docs/features.md) and a row in the "Feature tests" table of [docs/testing.md](docs/testing.md).
* A change to installation, configuration, operations or deployment updates [docs/installation.md](docs/installation.md), [docs/runbook.md](docs/runbook.md) or [docs/deploy-azure.md](docs/deploy-azure.md).
* A significant design decision, or a departure from these conventions, gets a decision record in `docs/decisions` (`NNNN-short-title.md`, with Context, Decision and Consequences).
* Tests keep the documentation honest: every documented `make` target and pipeline command must exist, and every referenced test must exist (`tests/test_operations_docs.py`).

## Walkthrough: adding a statistic

This walkthrough adds **grounded into double plays** (GIDP) for hitters: the number of times a batter hit into a double play.  It shows every layer a statistic passes through, in the order the work is done.  The same steps apply to any statistic.

### 1. Define the statistic

Decide, and write down in the pull request description:

* **Name and abbreviation:** grounded into double plays, `GIDP`; the GOLD column `GROUNDED_INTO_DOUBLE_PLAYS`, the API field `groundedIntoDoublePlays`.
* **Definition and source:** the batting record's `GIDP` column in the legacy `dbo.Batting` table (from the Lahman database).
* **Unknown values:** not recorded for many early seasons, so NULL then, never zero.
* **Where it appears:** player season and career batting, the API, the player page's season table and its CSV export.

### 2. Source ingestion: confirm the column reaches SILVER

Check each ingestion layer for the source column:

```bash
grep -n '"GIDP"' bbdp/catalog.py                                   # catalog: SQL Server DDL, extract, record policy
grep -n 'GIDP' snowflake/migrations/V002__bronze_legacy_tables.sql  # BRONZE.LAHMAN_BATTING
grep -n 'GIDP' snowflake/transform/silver/020_stats.sql             # SILVER.BATTING: TRY_CAST(GIDP AS INTEGER) AS GIDP
```

For `GIDP`, all three are present: the source column is already extracted, loaded and typed, so the work starts in GOLD.  **If the column were not yet extracted**, these are the steps:

1. Add it to the end of the table's column list in `bbdp/catalog.py`, with its SQL Server type.  The catalog drives the legacy table DDL, the extract, the record policy and the reconciliation, so no other pipeline code changes.
2. Record it in the same table's `added_columns`, with the migration that adds it to BRONZE, for example `added_columns={"newStat": "V011__add_new_stat_to_bronze.sql"}`.
3. Create that migration with the statement `python -c "from bbdp import ddl_gen; from bbdp.catalog import TABLES; t = next(t for t in TABLES if t.bronze_name == 'lahman_batting'); print(ddl_gen.added_column_ddl(t, 'newStat'))"` prints:
   ```sql
   ALTER TABLE BRONZE.LAHMAN_BATTING ADD COLUMN IF NOT EXISTS NEWSTAT VARCHAR;
   ```
4. Type it in SILVER (`TRY_CAST(NEWSTAT AS INTEGER) AS NEW_STAT` in `snowflake/transform/silver/020_stats.sql`).
5. The column must exist in the SQL Server source: the source system's owner adds it there, or, locally, `make legacy` recreates the legacy tables from the catalog.  Seasons extracted before the change have no value for it, which is NULL, not zero.

`tests/test_platform_units.py` checks that V002 still matches the catalog and that every added column has its migration.

### 3. Snowflake GOLD: season and career tables

In `snowflake/transform/gold/020_player_seasons.sql`, carry the value through `PLAYER_SEASON_BATTING`.  In the `stints` common table expression, sum it without `COALESCE`, so a season with no recorded value stays NULL:

```sql
        SUM(BB) AS BB, SUM(SO) AS SO, SUM(GIDP) AS GIDP,
```

and add it to the select list, after `HIT_BY_PITCH`:

```sql
    s.GIDP                                                             AS GROUNDED_INTO_DOUBLE_PLAYS,
```

Then add the career total to `PLAYER_CAREER_BATTING`:

```sql
    SUM(GROUNDED_INTO_DOUBLE_PLAYS) AS GROUNDED_INTO_DOUBLE_PLAYS,
```

GOLD is rebuilt in full by every build, so no migration is needed for GOLD columns.  Consider whether a data quality check is warranted; for GIDP, a validity check in `bbdp/dq/checks.yml` that each double play is also an at bat:

```yaml
  - name: batting_gidp_not_above_at_bats
    layer: SILVER
    table: SILVER.BATTING
    severity: WARN
    description: Grounding into a double play is an at bat, so GIDP should not exceed at bats.
    sql: SELECT COUNT(*) FROM SILVER.BATTING WHERE GIDP > AB
```

Then test it on Snowflake, in `tests/test_transforms_snowflake.py`, with a known value from the fixtures (`judgeaa01` grounded into 22 double plays in 2024):

```python
def test_season_batting_carries_grounded_into_double_plays(conn):
    cur = conn.cursor()
    cur.execute(
        "SELECT GROUNDED_INTO_DOUBLE_PLAYS FROM GOLD_STAGING.PLAYER_SEASON_BATTING "
        "WHERE PLAYER_ID = 'judgeaa01' AND SEASON = 2024"
    )
    assert cur.fetchone() == (22,)
```

Run `make test-snowflake`.  The test builds a transient database from the fixtures, runs every SQL file and data quality check, and drops the database.

### 4. API: REST and GraphQL

**REST** needs no change: the season and career endpoints select every GOLD column, and the API returns `GROUNDED_INTO_DOUBLE_PLAYS` as `groundedIntoDoublePlays`.

**GraphQL** exposes fields explicitly.  Add the field to `BattingSeason` (and to `CareerBatting` for the career total) in `app/api/src/graphql.ts`:

```graphql
  type BattingSeason {
    season: Int!, teams: String!, plateAppearances: Int, hits: Int, homeRuns: Int, rbi: Int,
    groundedIntoDoublePlays: Int,
    battingAvg: Float, onBasePct: Float, sluggingPct: Float, ops: Float
  }
```

The field is nullable, like every statistic: `app/api/test/graphql-nullability.test.ts` fails if a statistic is declared non-null.

**Tests.**  The API tests replay recorded results, which do not yet contain the new column.  Once a release built with the GOLD change has been published to your Snowflake account, refresh them with `cd app/api && npm run test:record`, then add a test that reads the field, for example in `app/api/test/graphql.test.ts`, asserting `groundedIntoDoublePlays` for a known player-season.  Include the refreshed recordings in the pull request.

**A leaderboard** (optional) is an explicit list: add an entry to `BATTING_STATS` in `app/api/src/repository.ts` (`gidp: { column: 'GROUNDED_INTO_DOUBLE_PLAYS', order: 'DESC', rate: false, label: 'Grounded into double plays' }`); the request validation follows from it.  The web application's statistic list in `app/web/src/pages/LeadersPage.tsx` and `BATTING_STAT_COLUMN` in `app/web/src/lib/leaders.ts` then need the same entry.

### 5. User interface

1. Add the field to the `BattingSeason` type in `app/web/src/lib/api.ts`, as `groundedIntoDoublePlays: number | null`.
2. Add a column to the batting season table in `app/web/src/pages/PlayerPage.tsx`, with the abbreviation as its heading and the definition as its tooltip:
   ```tsx
   { key: 'gidp', header: 'GIDP', title: 'Grounded into double plays', value: (r) => r.groundedIntoDoublePlays, align: 'right' },
   ```
   A null value is shown as a dash, and the table's CSV export includes the column automatically.
3. Add a component test that renders a season with and without a recorded value (for example, by extending `app/web/src/__tests__/derived.test.tsx`, which renders the player page).
4. Check the page at desktop and phone widths: the season table scrolls horizontally on a phone.

### 6. Documentation, review and release

1. Describe the statistic in [docs/features.md](docs/features.md) and add its tests to [docs/testing.md](docs/testing.md).
2. Run `make lint` and `make test`, and confirm the Snowflake job passes.
3. Open the pull request with the definition from step 1, and note the operational impact: here, none beyond the next build (no migration; GOLD gains a column at its next release).
4. After the merge, the next scheduled build publishes a release with the new column.  Confirm that `GOLD.RELEASE` names the new release and that the player page shows the column.

## Getting help

* The [runbook](docs/runbook.md) covers operating and recovering the platform.
* Questions about a design choice: start with the decision records, then ask in the pull request.
* Report a defect with the steps to reproduce it, what you expected, what happened, and the release id (`X-Gold-Release`) where relevant.
