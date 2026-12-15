# Installation

This guide takes a new machine from a clean clone to a running platform, then confirms each layer with a smoke test.  Steps 1 to 5 need no credentials or servers and were verified in a clean environment (Linux, Python 3.11, 3.12, and 3.13, Node.js 22): a fresh clone, a new virtual environment, pinned dependencies, the public data download, every test suite, and both application builds.  Steps 6 onward use your own Docker, SQL Server, and Snowflake account, and step 14 checks them.

## Prerequisites

| Requirement | Version | Notes |
|---|---|---|
| Python | 3.11, 3.12, or 3.13 (3.12 recommended; see `.python-version`) | Python 3.14 is not yet supported: some database drivers do not publish wheels for it, and pip would try to compile them. |
| Node.js and npm | Node 20 or 22 (22 recommended; see `.nvmrc`), npm 10 | `nvm use` selects the version in `.nvmrc`. |
| Docker | Docker Desktop, or Docker Engine with Compose v2 | Runs SQL Server, Airflow, and the application containers.  On Apple silicon, enable "Use Rosetta for x86_64/amd64 emulation" in Docker Desktop: the SQL Server image is published for amd64 only. |
| Git and make | Any recent version | Each `Makefile` target carries a one-line description. |
| Snowflake account | A trial account is sufficient | The one-time account setup needs a user with the `ACCOUNTADMIN` role (a trial's first user has it). |
| Database driver libraries | Normally none | `pymssql` and the Snowflake connector install from prebuilt wheels on supported platforms.  If pip ever compiles `pymssql` from source, install FreeTDS first: `brew install freetds` (macOS) or `sudo apt-get install freetds-dev` (Debian or Ubuntu). |

## 1. Clone

```bash
git clone https://github.com/<owner>/baseball-systems-platform.git
cd baseball-systems-platform
```

## 2. Create a Python virtual environment

```bash
make venv                      # creates .venv with Python 3.12 if available
source .venv/bin/activate      # Windows: .venv\Scripts\activate
python --version               # expect 3.11, 3.12, or 3.13
```

## 3. Install dependencies at tested versions

```bash
make setup
```

This installs the Python packages listed in `requirements-dev.txt` at the exact versions in `constraints.txt` (tested on Python 3.11 to 3.13), and the Node packages for the API and web app from their `package-lock.json` files with `npm ci`.  The Airflow image is the one exception: it installs the same requirements under Airflow's own published constraints, which the requirements are kept compatible with.

## 4. Download the public data

```bash
make data
```

This downloads the Lahman Baseball Database and the Chadwick Bureau player register (about 46 MB, typically under a minute), generates the synthetic scouting reports, and then validates every seed file (existence, columns, and values) without a database.  The data is not committed to the repository; `data/` is git-ignored.  Expect the last line to read `All 8 seed files are valid.`

## 5. Run the tests that need no credentials

```bash
make test
```

Expected: every Python test passes (the Snowflake end-to-end tests report as skipped), the API tests pass on recorded query results, and the web tests pass.  `make lint` runs ruff, ESLint, and the TypeScript compilers.

## 6. Configure the environment

```bash
cp .env.example .env
chmod 600 .env
```

Set at least:

* `MSSQL_SA_PASSWORD`: any password that meets SQL Server's policy (at least eight characters, with three of: upper case, lower case, digits, symbols).
* The Snowflake settings in step 7.

`.env` is git-ignored; never commit it.

## 7. Create Snowflake credentials (key pairs)

The platform authenticates to Snowflake with key pairs.  Create one for yourself (pipelines and setup) and one for the API's service user.  The keys must be unencrypted PKCS#8 files; keep them outside the repository, readable only by you.

```bash
mkdir -p ~/.snowflake && cd ~/.snowflake
openssl genrsa 2048 | openssl pkcs8 -topk8 -inform PEM -out engineer_rsa_key.p8 -nocrypt
openssl rsa -in engineer_rsa_key.p8 -pubout -out engineer_rsa_key.pub
openssl genrsa 2048 | openssl pkcs8 -topk8 -inform PEM -out app_rsa_key.p8 -nocrypt
openssl rsa -in app_rsa_key.p8 -pubout -out app_rsa_key.pub
chmod 600 *.p8
cd -
```

In a Snowflake worksheet, as `ACCOUNTADMIN`, register your public key (the file's contents without the BEGIN and END lines):

```sql
ALTER USER <your_user> SET RSA_PUBLIC_KEY = '<contents of engineer_rsa_key.pub>';
```

Then set in `.env`:

```bash
SNOWFLAKE_ACCOUNT=<orgname>-<accountname>     # from Admin > Accounts, or the account URL
SNOWFLAKE_USER=<your_user>
SNOWFLAKE_PRIVATE_KEY_PATH=/Users/<you>/.snowflake/engineer_rsa_key.p8
SNOWFLAKE_APP_USER=BASEBALL_APP_SVC
SNOWFLAKE_APP_PRIVATE_KEY_PATH=/Users/<you>/.snowflake/app_rsa_key.p8
```

## 8. Start SQL Server and Airflow

```bash
make platform-up               # first build takes several minutes
```

SQL Server listens on `localhost:1433` once its health check passes (`docker compose ps` shows it as healthy).  Airflow is at http://localhost:8081; it reads `.env`, mounts your Snowflake private key as a Docker secret, and on first start creates the `gold_release` pool, and the standalone mode prints the generated admin password in the container log (`docker compose logs airflow | grep -i password`).

## 9. Create and load the legacy database

```bash
make legacy
```

This creates the `BaseballOps` database, its tables, and the legacy reporting views, then loads the seed files all or nothing: every file is validated first, staged, and swapped in within one transaction.

## 10. Set up Snowflake

```bash
make snowflake-account         # as ACCOUNTADMIN: roles, warehouses, resource monitor, database
make snowflake-migrate         # versioned schema migrations (V001 onward)
```

Then create the API's service user, as `ACCOUNTADMIN`:

```sql
CREATE USER IF NOT EXISTS BASEBALL_APP_SVC TYPE = SERVICE
  DEFAULT_ROLE = BASEBALL_APP_READER DEFAULT_WAREHOUSE = BASEBALL_APP_WH
  RSA_PUBLIC_KEY = '<contents of app_rsa_key.pub>';
GRANT ROLE BASEBALL_APP_READER TO USER BASEBALL_APP_SVC;
GRANT ROLE BASEBALL_SCOUTING_READER TO USER BASEBALL_APP_SVC;   -- used only for users with the scouting role
```

## 11. Run the pipelines

```bash
make vendor-feed               # today's player identifier feed
make rosters                   # today's 40-man rosters for all 30 clubs (MLB Stats API)
make pipeline                  # extract, load, reconcile, build, check (data quality and parity), publish
make publish-rosters           # later, each day: refreshed rosters, published as a new release
```

Each release records the exact inputs it was built from, and the roster checks expect a 40-man roster for every club, so load rosters before the first `make pipeline`.  Without network access to the MLB Stats API, set `ROSTER_EXPECTED_TEAM_IDS=none` in `.env` to publish a release that deliberately carries no current rosters; the checks then expect none.  A subset of clubs (for example, a partial load) is a comma-separated list of MLB team ids.

`make vendor-feed` loads the register file that `make data` saved under that day's date (`data/landing/chadwick/<date>/`).  If you run it on a later day, pass the date: `python -m bbdp.pipelines vendor-register --feed-date <date>`.  `make pipeline` ends by publishing the first gold release.  If a gate fails, the run stops with the reason, and the runbook ([runbook.md](runbook.md)) describes the response.

## 12. Start the application

```bash
make app-up                    # API (reads Snowflake GOLD) and web app
```

Open http://localhost:8080.  Locally there is no sign-in: `AUTH_MODE=none` acts as a local user with every role, which the API permits only because Compose publishes its port on `127.0.0.1` (every published port is bound to localhost).  To require sign-in, set `AUTH_MODE=oidc` and the `OIDC_*` settings in `.env` (see `.env.example` and [deploy-azure.md](deploy-azure.md#sign-in-and-roles-microsoft-entra-id)); the API then refuses requests without a valid token from your identity provider.  The containers read the API's private key from the path in `SNOWFLAKE_APP_PRIVATE_KEY_PATH` as a Docker secret.  To run outside containers instead: `cd app/api && npm run dev` (http://localhost:4000) and `cd app/web && npm run dev` (http://localhost:5173).

## 13. Optional: refresh the API recordings and run the Snowflake tests

```bash
cd app/api && npm run test:record && cd -    # recordings from your published GOLD
make test-snowflake                          # SQL end to end in a transient database, then the API live
```

## 14. Smoke test

```bash
make smoke
```

With `AUTH_MODE=oidc`, pass an access token: `API_TOKEN=<token> make smoke`.  Each configured layer is checked and reported as `PASS`, `FAIL`, or `SKIP`, and the command exits with an error if anything failed.  On a complete installation the output looks like:

```
PASS  seed       8 files, 521,331 rows
PASS  sqlserver  8 legacy tables match their seed files
PASS  snowflake  migrations current; GOLD release 20261214T060000 complete
PASS  api        healthy, release 20261214T060000, latest season 2025, roles: viewer, scouting, ops, assistant
PASS  web        application page served at http://localhost:8080
```

A layer that is not configured is skipped (for example, `SKIP  snowflake  SNOWFLAKE_ACCOUNT not set`), and each failure names the step that fixes it.  Use `--skip api web` (through `python scripts/smoke_test.py`) to leave out layers that are not running.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `pip` tries to compile `pymssql` or `pyreadr` | An unsupported Python version (3.14 or later); use 3.11 to 3.13. |
| SQL Server container exits immediately | `MSSQL_SA_PASSWORD` does not meet the password policy, or Rosetta emulation is off on Apple silicon. |
| `make snowflake-account` reports insufficient privileges | The user in `SNOWFLAKE_USER` does not have `ACCOUNTADMIN`. |
| `JWT token is invalid` from Snowflake | The public key registered for the user does not match the private key file, or `SNOWFLAKE_ACCOUNT` is not in `<orgname>-<accountname>` form. |
| Airflow tasks stay queued | The `gold_release` pool is missing; run `docker compose exec airflow airflow pools set gold_release 1 "One GOLD release at a time"`. |
