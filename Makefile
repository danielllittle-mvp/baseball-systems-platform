.PHONY: setup data legacy snowflake-account snowflake-migrate pipeline vendor-feed rosters publish-rosters rollback-gold test test-snowflake lint app-up platform-up

setup:            ## Python and Node dependencies
	python -m pip install -r requirements-dev.txt
	cd app/api && npm ci
	cd app/web && npm ci

data:             ## Download public data (Lahman, Chadwick register) and generate synthetic scouting reports
	python scripts/fetch_public_data.py

legacy:           ## Create and load the legacy SQL Server database
	python -m bbdp.legacy setup
	python -m bbdp.legacy load

snowflake-account: ## Roles, warehouses, resource monitor, database (ACCOUNTADMIN)
	python -m bbdp.migrate account

snowflake-migrate: ## Versioned schema migrations
	python -m bbdp.migrate up

vendor-feed:      ## Load today's vendor id feed
	python -m bbdp.pipelines vendor-register

pipeline:         ## SQL Server -> BRONZE -> reconcile -> SILVER -> GOLD -> parity
	python -m bbdp.pipelines legacy-migration

rosters:          ## MLB Stats API 40-man rosters for all clubs
	python -m bbdp.pipelines mlb-rosters

publish-rosters:  ## New GOLD release with today's CURRENT_ROSTERS (after make rosters)
	python -m bbdp.pipelines publish-rosters

rollback-gold:    ## Swap the previous GOLD release back in (until the next build starts)
	python -m bbdp.pipelines rollback-gold

test:             ## Suites that need no credentials: Python units, API (recorded results), web
	python -m pytest -q
	cd app/api && npm test
	cd app/web && npm test

test-snowflake:   ## SQL end to end on Snowflake in a transient test database, then the API against published GOLD
	BBDP_SNOWFLAKE_TESTS=1 python -m pytest -q tests/test_transforms_snowflake.py
	cd app/api && npm run test:snowflake

lint:
	ruff check . && ruff format --check bbdp scripts tests dags
	cd app/api && npm run lint && npm run typecheck
	cd app/web && npm run typecheck

app-up:           ## API (Snowflake GOLD, settings from .env) + web at http://localhost:8080
	docker compose --profile app up --build

platform-up:      ## SQL Server + Airflow (http://localhost:8081)
	docker compose --profile platform up --build
