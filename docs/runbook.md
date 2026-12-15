# Runbook

Operating procedures for the scheduled pipelines.  Every run writes to `OPS.PIPELINE_RUNS` and `OPS.STEP_RUNS`; start there, or on the application's Data health page.

## Daily schedule (UTC)

| DAG | Schedule | Depends on |
|---|---|---|
| `vendor_register_feed` | 05:00, waits up to 6 hours for the file | Vendor drop in `landing/chadwick/<date>/` |
| `legacy_migration_daily` | 06:00 | SQL Server nightly loads complete |
| `mlb_rosters_daily` | 13:30 | MLB Stats API |

## Alert: reconciliation mismatch

**Meaning:** bronze does not match SQL Server for the batch.  Silver and gold were not rebuilt; consumers are still reading the last good gold.

1. Find the mismatches:
   ```sql
   SELECT TABLE_NAME, PARTITION_VALUE, METRIC, SOURCE_VALUE, TARGET_VALUE
   FROM OPS.RECONCILIATION_RESULTS
   WHERE STATUS = 'MISMATCH' AND BATCH_ID = '<batch>' ORDER BY 1, 2, 3;
   ```
2. If only the newest season differs, the extract probably overlapped a legacy load still in progress.  Re-run the DAG for the same logical date: the extract, load, and reconciliation repeat for that batch and replace its rows.
3. If older seasons differ, compare the extract manifest (`data/extracts/<batch>/manifest.json`) with the `COPY` results in `OPS.STEP_RUNS`.  A count difference here points to the file or the load; a sum difference with equal counts points to a parsing problem (check the quoting of text values).
4. Do not bypass the gate.  Record the cause in the incident notes.

## Alert: data quality check failed

**ERROR severity:** the release was not published; consumers keep the current release.  **WARN severity:** the release was published; the alert is informational.

1. Find the failing checks:
   ```sql
   SELECT CHECK_NAME, SEVERITY, FAILING_ROWS, THRESHOLD, DESCRIPTION
   FROM OPS.DQ_RESULTS WHERE RUN_ID = '<run>' AND STATUS = 'FAIL';
   ```
2. Run the check's SQL from `bbdp/dq/checks.yml` with `LIMIT 50` instead of `COUNT(*)` to see the rows.
3. Source defect: confirm with the data owner, then either correct the source or, if the defect is accepted, document it in the check's description and adjust the threshold in a reviewed pull request.
4. Transformation defect: fix the SQL, add a fixture case that reproduces it, and re-run the DAG for the same date.

## Alert: report parity failed

**Meaning:** the candidate passed data quality, but at least one legacy report disagrees with its rebuild.  The release was not published; consumers keep the current release.

1. Find the mismatches:
   ```sql
   SELECT LEGACY_REPORT, GOLD_TABLE, METRIC, LEGACY_VALUE, SNOWFLAKE_VALUE
   FROM OPS.PARITY_RESULTS WHERE RUN_ID = '<run>' AND STATUS = 'MISMATCH';
   ```
   Aggregate metrics are named `row_count`, `sum_hits` and so on.  Keyed comparisons record `<comparison>.differing_keys` (how many seasons, team-seasons or player-seasons differ) and up to 25 examples named `<comparison>[<key>].<column>`, for example `recent_player_seasons[playerA/2025].home_runs`.
2. Compare the legacy view in SQL Server with the candidate table in `GOLD_STAGING` (still intact until the next build) to find the rows that differ.
3. Transformation defect: fix the gold SQL, add a fixture case, and re-run the DAG for the same date.
4. Deliberate difference (the migration corrects a legacy defect): add an entry to `ACCEPTED_DIFFERENCES` in `bbdp/parity.py` with the reason, approver, and date, through a reviewed pull request.  It will be recorded as `ACCEPTED` with its reason on every run.

## Alert: vendor feed late

The sensor waited six hours and recorded `LATE` in `OPS.FEED_ARRIVALS`.  Silver continues to use the most recent accepted feed, so the identifier cross-reference is at most one day stale.

1. Confirm with the vendor whether the file will be delivered.
2. When it arrives, clear the failed `wait_for_file` task (or run `airflow dags backfill vendor_register_feed -s <date> -e <date>`).

## Alert: vendor feed quarantined

The file failed validation (header, blank keys, non-numeric ids, or a volume drop of more than 5 percent) and was moved to `landing/quarantine/`.  Retrying cannot fix it, so the task does not retry.

1. Read the reason in `OPS.FEED_ARRIVALS.MESSAGE`.
2. Ask the vendor for a corrected file.  If a real volume change is expected (for example, a deliberate purge), confirm it in writing, then load with an approved one-time override.

## Recovery and backfills

* Every step is idempotent for its batch or date: loads delete their own batch before `COPY ... FORCE = TRUE`, and gold is rebuilt from the reconciled batch.
* Resume a legacy batch whose extract is on this machine (for example after fixing a failed gate): `python -m bbdp.pipelines legacy-migration --batch-id <batch>`.  It is refused when the extract is not there: a new extract would record today's SQL Server data under an earlier batch id.
* Rebuild roster history: `airflow dags backfill mlb_rosters_daily -s 2026-02-15 -e 2026-03-31`.
* Roll back the latest release: `python -m bbdp.pipelines rollback-gold` (or `make rollback-gold`).  It swaps the previous release, kept in `GOLD_STAGING`, back into `GOLD` and confirms the release id in `GOLD.RELEASE`.  Pause the `legacy_migration_daily` and `mlb_rosters_daily` DAGs first, because the next build overwrites `GOLD_STAGING`.  Rollback is refused once a newer build has started, and whenever `GOLD_STAGING` does not hold the release recorded as live immediately before the current one (for example, a candidate whose publication failed).
* Check which release is live and what happened to recent releases:
  ```sql
  SELECT * FROM GOLD.RELEASE;
  SELECT RELEASE_ID, PREVIOUS_RELEASE_ID, KIND, STATUS, PUBLISHED_AT, DETAIL
  FROM OPS.RELEASE_HISTORY ORDER BY PREPARED_AT DESC LIMIT 10;
  ```
* After a publish or rollback failed in a way that leaves the outcome unclear (a lost connection, an error during the swap): run `python -m bbdp.pipelines release-status` (or `make release-status`) before anything else.  It reads which release `GOLD` serves, locks `GOLD_STAGING` and verifies the lock, and settles any release left `PREPARED` as `PUBLISHED` or `FAILED`.  Every publish and rollback runs the same settlement first.
* Restore an older state: `python -m bbdp.pipelines restore-release --from-release <release id>`.  It rebuilds that release from its recorded inputs (`OPS.RELEASE_INPUTS`; bronze keeps every batch), runs every data quality check, and publishes a new release that records `RESTORED_FROM_RELEASE_ID`.  It is refused when any input is no longer in bronze exactly.  (Time Travel on individual tables is not a substitute: after each swap the name `GOLD.<table>` refers to a different table, and restoring tables one at a time would mix releases.)
* Seed the legacy database again: `python -m bbdp.legacy load` validates every file first and replaces all tables in one transaction; a failure leaves the previous contents in place.

## Access and secrets

* Pipelines authenticate with key pairs; private keys live in the secret store, never in the repository.
* The API uses a service user with two Snowflake roles: `BASEBALL_APP_READER` for general data and `BASEBALL_SCOUTING_READER`, used only for users with the `scouting` application role.
* Application access is granted in the identity provider (app roles `viewer`, `scouting`, `ops`, `assistant`), not in the API.  Review role assignments with the quarterly access review.
* Audit events (`"type":"audit"` in the API's log): `auth_failed`, `access_denied`, `scouting_read`, `ops_read`, `assistant_question`.  A burst of `auth_failed` from one address, or `access_denied` for `scouting`, is worth a look.
* After upgrading to migration V010 (`OPS.RELEASE_INPUTS` and the identifier columns), releases published earlier have no recorded inputs and cannot be restored with `restore-release`; rollback still works for the most recent one.  Load rosters before the next full build, or set `ROSTER_EXPECTED_TEAM_IDS=none`, because the roster completeness checks now gate full builds too.
* After upgrading to migration V009 (`OPS.RELEASE_HISTORY`), the live release is recorded on the next publish with kind `UNKNOWN` and no predecessor, so the first rollback is possible only after the first release published with history.
* After upgrading to migration V008, re-run `python -m bbdp.migrate account` (it creates `BASEBALL_SCOUTING_READER`) before `python -m bbdp.migrate up`, then publish a release so the new per-table grants apply.
* Quarterly: run `snowflake/ops/access_review.sql` and rotate keys.
