# Testing

| Suite | Runs | Needs | Command |
|---|---|---|---|
| Python units: loaders, releases, parity, data quality framework, migrations, smoke test | Every pull request, Python 3.11 to 3.13 | Nothing | `pytest -q` |
| Airflow DAG integrity: imports, task order, pools, callbacks | Every pull request | Airflow 2.10.5 | `pytest -q tests/test_dags.py` |
| API: REST, GraphQL, assistant, authentication, roles, audit, cache consistency | Every pull request | Nothing (recorded query results) | `cd app/api && npm test` |
| Web: formatting, access helpers, data loading, release reloads | Every pull request | Nothing | `cd app/web && npm test` |
| SQL end to end on Snowflake: bronze load, every silver and gold file, data quality, release publish and rollback, scouting grants | Pushes to main and on demand | Snowflake secrets | `make test-snowflake` |
| API live against published gold | With the Snowflake job | A published release | `cd app/api && npm run test:snowflake` |
| Installation smoke test | After installation | Running services | `make smoke` |

## Regression tests for the principal risks

| Scenario | Expected behavior | Test |
|---|---|---|
| Missing legacy CSV | Existing records preserved; no statement reaches the database | `tests/test_legacy_loader.py::test_missing_file_changes_nothing` |
| Invalid CSV header | Load rejected before any statement | `tests/test_legacy_loader.py::test_missing_column_changes_nothing`, `::test_invalid_value_changes_nothing` |
| Failed insert halfway through load | Previous data restored (one transaction, rolled back) | `tests/test_legacy_loader.py::test_failure_during_reload_rolls_back_every_table`, `::test_failure_while_staging_never_truncates` |
| Failed gold publication | Previous complete release remains live | `tests/test_gold_release.py::test_any_failure_before_or_during_the_swap_leaves_gold_unchanged`, `::test_incomplete_candidate_is_never_published` |
| Failed report parity | Publication prevented | `tests/test_parity_gate.py::test_parity_mismatch_stops_the_release`, `::test_parity_runs_on_the_candidate_before_the_swap` |
| Repeated batch execution | No duplicate records; a failed or short re-run keeps the previous rows | `tests/test_bronze_loads.py::test_repeated_batch_execution_never_duplicates_rows`, `::test_a_failed_reload_keeps_the_previous_rows`, `::test_a_short_load_is_rolled_back` |
| Late vendor submission | Recorded as LATE and alerted once; the sensor waits without holding a worker | `tests/test_bronze_loads.py::test_a_late_vendor_feed_is_recorded_and_alerted_once`, `tests/test_dags.py::test_a_late_vendor_feed_triggers_the_lateness_alert` |
| Failed vendor replacement | Previously accepted feed preserved | `tests/test_bronze_loads.py::test_a_failed_vendor_replacement_keeps_the_accepted_feed`; invalid files: `tests/test_platform_units.py` (header, volume drop, quarantine) |
| Pitcher records 20 outs | Displays 6.2 IP | `app/web/src/__tests__/format.test.ts` (18, 19, 20, 21 outs); in gold: `tests/test_transforms_snowflake.py::test_innings_use_baseball_notation` |
| Rapid player searches | Latest search results displayed, even if an older response arrives last | `app/web/src/__tests__/hooks.test.tsx` |
| Snowflake unavailable | 503 with a meaningful message and retry hint (REST); `SERVICE_UNAVAILABLE` (GraphQL); other errors stay masked | `app/api/test/unavailable.test.ts` |
| New data published | Cached results refreshed; responses name their release; the web app reloads the page as a whole | `app/api/test/release-consistency.test.ts`, `app/api/test/release.test.ts`, `app/web/src/__tests__/release.test.ts` |

## Conventions

* A defect fix comes with a test that fails without the fix.
* Tests that need a server use a fake that models the behavior under test (row counts, transactions, schema swaps, release ids), and the Snowflake end-to-end suite exercises the same paths on Snowflake itself.
* API tests replay recorded query results; a query with no recording fails, so changed SQL cannot pass unnoticed.  Refresh with `npm run test:record` against Snowflake.
