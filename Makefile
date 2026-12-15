.PHONY: venv doctor setup data check-data smoke legacy snowflake-account snowflake-migrate pipeline vendor-feed rosters publish-rosters rollback-gold release-status restore-release test test-snowflake lint app-up platform-up app-down platform-down app-restart platform-restart app-logs platform-logs ps

# Run the Python targets inside the virtual environment (source .venv/bin/activate),
# or override: make setup PYTHON=/path/to/python
PYTHON ?= python

# pymssql has prebuilt wheels for macOS 15 and later only; on earlier macOS pip compiles it
# against FreeTDS.  Homebrew on Apple silicon installs under /opt/homebrew, which compilers do
# not search by default, so pass its include and library paths when FreeTDS is installed.
ifeq ($(shell uname -s),Darwin)
FREETDS_PREFIX := $(shell brew --prefix --installed freetds 2>/dev/null)
ifneq ($(FREETDS_PREFIX),)
export CFLAGS := -I$(FREETDS_PREFIX)/include $(CFLAGS)
export LDFLAGS := -L$(FREETDS_PREFIX)/lib $(LDFLAGS)
endif
endif

venv:             ## Create .venv with a supported Python (3.11 to 3.13; 3.12 recommended)
	python3.12 -m venv .venv || python3 -m venv .venv
	.venv/bin/python -m pip install --upgrade pip

doctor:           ## Check prerequisites: Python, venv, build tools and FreeTDS, Node, Docker, ports, .env, keys
	$(PYTHON) scripts/doctor.py

setup:            ## Python dependencies at tested versions, and Node dependencies from the lock files
	$(PYTHON) scripts/doctor.py --preflight
	$(PYTHON) -m pip install -r requirements-dev.txt -c constraints.txt
	cd app/api && npm ci
	cd app/web && npm ci

data:             ## Download public data (Lahman, Chadwick register) and generate synthetic scouting reports
	$(PYTHON) scripts/fetch_public_data.py
	$(PYTHON) -m bbdp.legacy check

check-data:       ## Validate the seed files without a database
	$(PYTHON) -m bbdp.legacy check

smoke:            ## Check every configured layer: seed files, SQL Server, Snowflake, API, web
	$(PYTHON) scripts/smoke_test.py

legacy:           ## Create and load the legacy SQL Server database
	$(PYTHON) -m bbdp.legacy setup
	$(PYTHON) -m bbdp.legacy load

snowflake-account: ## Roles, warehouses, resource monitor, database (ACCOUNTADMIN)
	$(PYTHON) -m bbdp.migrate account

snowflake-migrate: ## Versioned schema migrations
	$(PYTHON) -m bbdp.migrate up

vendor-feed:      ## Load today's vendor id feed
	$(PYTHON) -m bbdp.pipelines vendor-register

pipeline:         ## SQL Server -> BRONZE -> reconcile -> SILVER -> GOLD candidate -> DQ and parity gates -> release
	$(PYTHON) -m bbdp.pipelines legacy-migration

rosters:          ## MLB Stats API 40-man rosters for all clubs
	$(PYTHON) -m bbdp.pipelines mlb-rosters

publish-rosters:  ## New GOLD release with today's CURRENT_ROSTERS (after make rosters)
	$(PYTHON) -m bbdp.pipelines publish-rosters

rollback-gold:    ## Swap the previous GOLD release back in (until the next build starts)
	$(PYTHON) -m bbdp.pipelines rollback-gold

release-status:   ## Confirm the live GOLD release, lock GOLD_STAGING, settle unrecorded outcomes
	$(PYTHON) -m bbdp.pipelines release-status

restore-release:  ## Rebuild a past release from its recorded inputs as a new release: make restore-release FROM=<release id>
	@test -n "$(FROM)" || { echo "Usage: make restore-release FROM=<release id>"; exit 1; }
	$(PYTHON) -m bbdp.pipelines restore-release --from-release $(FROM)

test:             ## Suites that need no credentials: Python units, API (recorded results), web
	$(PYTHON) -m pytest -q
	cd app/api && npm test
	cd app/web && npm test

test-snowflake:   ## SQL end to end on Snowflake in a transient test database, then the API against published GOLD
	BBDP_SNOWFLAKE_TESTS=1 $(PYTHON) -m pytest -q tests/test_transforms_snowflake.py
	cd app/api && npm run test:snowflake

lint:
	ruff check . && ruff format --check bbdp scripts tests dags
	cd app/api && npm run lint && npm run typecheck
	cd app/web && npm run typecheck

# Containers (docs/installation.md, "Starting, stopping and restarting the containers").
# The up targets build, start in the background and wait until every container is running and
# healthy; down removes the containers but keeps the SQL Server data volume.
app-up:           ## API (Snowflake GOLD, settings from .env) + web at http://localhost:8080
	docker compose --profile app up --build --detach --wait

platform-up:      ## SQL Server + Airflow (http://localhost:8081)
	docker compose --profile platform up --build --detach --wait

app-down:         ## Stop and remove the API and web containers
	docker compose --profile app down

platform-down:    ## Stop and remove SQL Server and Airflow (the SQL Server data volume is kept)
	docker compose --profile platform down

app-restart:      ## Restart the API and web containers (no rebuild; .env changes need app-up)
	docker compose --profile app restart

platform-restart: ## Restart SQL Server and Airflow (no rebuild; .env changes need platform-up)
	docker compose --profile platform restart

app-logs:         ## Follow the API and web logs (Ctrl+C stops following, not the containers)
	docker compose --profile app logs --follow --tail 100

platform-logs:    ## Follow the SQL Server and Airflow logs
	docker compose --profile platform logs --follow --tail 100

ps:               ## Status and health of every container
	docker compose --profile platform --profile app ps
