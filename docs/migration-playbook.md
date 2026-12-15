# Migration playbook: SQL Server to Snowflake

How a legacy report, model input, or application moves from SQL Server to Snowflake without disrupting the people who depend on it.  The platform supports the hybrid period by design: legacy systems stay in production while all new development is built on Snowflake.

## Phases

| Phase | Work | Exit criteria |
|---|---|---|
| 1. Inventory | List legacy tables, views, procedures, and jobs; record owners, consumers, schedules, and dependencies | Every object has an owner and a target (migrate, rebuild, or retire) |
| 2. Land | Add the table to `bbdp/catalog.py`; regenerate the bronze migration; extract and load daily | Reconciliation matches for 10 consecutive daily runs |
| 3. Rebuild | Write the silver and gold SQL; add data quality checks and a fixture test | Tests pass in CI; no blocking checks fail on full data |
| 4. Prove | Add a parity specification comparing the legacy report with its gold rebuild; from then on it gates every release | Parity holds for 10 consecutive daily runs; the consumer's owner reviews the results |
| 5. Cut over | Point the consumer at the gold table or the API; keep the legacy object running | Consumer owner signs off; rollback is a configuration change |
| 6. Retire | Stop the legacy job; archive the object | One full reporting cycle (for example, a month-end) with no rollback |

## Adding a legacy table

1. Add a `LegacyTable` entry to `bbdp/catalog.py`: columns, primary key, partition column, and the measures to reconcile.
2. `python -m bbdp.ddl_gen > snowflake/migrations/V00N__<name>.sql` for a new table, as a new migration.  Applied migrations are never edited.
3. Add silver and gold SQL, and a fixture file under `tests/fixtures`.
4. Add data quality checks to `bbdp/dq/checks.yml`.  Use ERROR only for conditions that must stop a publish.
5. Open a pull request; CI runs the SQL and the checks.

## Stored procedure translation

| T-SQL pattern | Snowflake approach |
|---|---|
| Procedure that truncates and reloads a reporting table | A gold SQL file, built in `GOLD_STAGING` and published with the rest of the release by schema swap |
| Temporary tables between steps | Common table expressions, or `CREATE TEMPORARY TABLE` in the same session |
| `ROW_NUMBER()` dedupe in a subquery | `QUALIFY ROW_NUMBER() OVER (...) = 1` |
| Cursor loops | Set-based SQL; if unavoidable, a Python step in the pipeline |
| `MERGE` for incremental loads | `MERGE` is supported; prefer full rebuild while volume allows |
| Scheduled SQL Agent or Autosys job | Airflow task with retries, alerting, and a run record in `OPS` |

## Rollback

During phases 5 and 6, rollback means pointing the consumer back at the legacy object, which is still loaded.  After retirement, a bad gold release is rolled back with `rollback-gold`, which restores the previous release (see the runbook).
