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

## Recovery operations

Five operations, each a single command.  None of them reuses a release id: every publication, including a restoration, gets a new one, and the source batch it was built from is recorded separately ([decision 0012](decisions/0012-release-inputs-and-identifiers.md)).  Start with the status query, and finish with the verification query given for the operation.

```sql
-- Status: what is live, what happened recently, and what each release was built from
SELECT RELEASE_ID, KIND, STATUS, SOURCE_BATCH_ID, RESTORED_FROM_RELEASE_ID, PREVIOUS_RELEASE_ID,
       PUBLISHED_AT, DETAIL
FROM OPS.RELEASE_HISTORY ORDER BY PREPARED_AT DESC LIMIT 10;
SELECT RELEASE_ID, KIND, PREVIOUS_RELEASE_ID FROM GOLD.RELEASE;
```

| Situation | Operation |
|---|---|
| A run failed and the cause is fixed | [1. Retry the failed execution](#1-retry-a-failed-execution) |
| The latest release is wrong | [2. Roll back the latest publication](#2-roll-back-the-latest-publication) |
| An older state is needed, or the release before last | [3. Restore a historical release](#3-restore-a-historical-release-from-its-source-batch) |
| The live data is right but must be published again (for example, after a grants problem) | [4. Republish under a new release id](#4-republish-under-a-new-release-id) |
| A publish or rollback stopped with an unclear outcome | [5. Recover from an interrupted publication](#5-recover-from-an-interrupted-publication) |

Pause the `legacy_migration_daily` and `mlb_rosters_daily` DAGs before operations 2 to 5, so that a scheduled build does not start in the middle; every operation also takes the `gold_release` pool's single slot when run from Airflow.

### 1. Retry a failed execution

* **Transient failure** (a timeout, a lost connection): Airflow retries automatically (two retries with backoff).  To retry by hand, clear the failed task in the Airflow UI.  The DAG passes the extract's batch id between tasks, so a cleared task reprocesses exactly that batch.
* **Failed gate after a fix** (reconciliation, data quality, parity): clear `build_check_publish` (or `reconcile`) for that run in Airflow, or from a shell where the extract is present:
  ```bash
  python -m bbdp.pipelines legacy-migration --batch-id <batch>
  ```
  This is refused when the batch was not extracted on this machine, because a new extract would record today's SQL Server data under an earlier batch id.  Run without `--batch-id` for a new extract instead.

Expected: a new release id is published; the earlier attempt, if it reached the publish step, stays recorded as `FAILED`.

```sql
SELECT RELEASE_ID, STATUS, SOURCE_BATCH_ID, TRANSFORMATION_RUN_ID FROM OPS.RELEASE_HISTORY
WHERE SOURCE_BATCH_ID = '<batch>' ORDER BY PREPARED_AT;      -- the new release is PUBLISHED
```

Tests: `tests/test_gold_release.py::test_a_failed_publication_is_retried_under_a_new_release_id`, `tests/test_parity_gate.py::test_a_batch_is_never_re_extracted_under_an_earlier_id`.

### 2. Roll back the latest publication

```bash
python -m bbdp.pipelines rollback-gold        # or: make rollback-gold
```

It swaps the previous release, kept in `GOLD_STAGING`, back into `GOLD`, but only when the release history shows that `GOLD_STAGING` holds the release that was live immediately before the current one and that it was published successfully.  It is refused once a newer build has started (the schema no longer holds a complete release), for a candidate whose publication failed, and for a release already rolled back; use operation 3 then.

Expected: the previous release is live; the withdrawn one is `ROLLED_BACK`.

```sql
SELECT RELEASE_ID FROM GOLD.RELEASE;                          -- the previous release id
SELECT RELEASE_ID, STATUS FROM OPS.RELEASE_HISTORY ORDER BY UPDATED_AT DESC LIMIT 2;
-- <previous> PUBLISHED, <withdrawn> ROLLED_BACK
```

Tests: `tests/test_gold_release.py::test_rollback_restores_the_previous_release`, `::test_rollback_after_a_failed_swap_never_promotes_the_failed_release`, `::test_a_rolled_back_release_cannot_be_rolled_forward_again`, `::test_rollback_is_refused_once_a_newer_build_has_started`.

### 3. Restore a historical release from its source batch

Find the release built from the source batch you need, then restore it:

```sql
SELECT RELEASE_ID, PUBLISHED_AT, STATUS FROM OPS.RELEASE_HISTORY
WHERE SOURCE_BATCH_ID = '<batch>' AND PUBLISHED_AT IS NOT NULL ORDER BY PUBLISHED_AT DESC;
```

```bash
python -m bbdp.pipelines restore-release --from-release <release id>   # or: make restore-release FROM=<release id>
```

It rebuilds that release from its recorded inputs (`OPS.RELEASE_INPUTS`: the legacy batch, vendor file and roster snapshots, all still in bronze), runs every data quality check, and publishes a new release that records `RESTORED_FROM_RELEASE_ID`.  Legacy report parity is not rerun, because SQL Server holds only current data; the original release passed parity when it was published.  The restoration is refused, naming the missing input, when bronze no longer holds an input exactly; and for releases published before inputs were recorded (migration V010).  A batch that never reached a published release can be published only by resuming it (operation 1) while its extract is available.

Expected: a new release id is live, with the original source lineage.

```sql
SELECT RELEASE_ID, KIND, RESTORED_FROM_RELEASE_ID, SOURCE_BATCH_ID FROM OPS.RELEASE_HISTORY
ORDER BY PREPARED_AT DESC LIMIT 1;                             -- RESTORE, <release id>, <batch>
SELECT DISTINCT SOURCE, SOURCE_BATCH_ID FROM GOLD.DATA_FRESHNESS;  -- the original inputs
```

Tests: `tests/test_gold_release.py::test_a_past_release_is_restored_as_a_new_release_with_its_original_lineage`, `::test_restoration_is_refused_when_an_input_is_no_longer_in_bronze`, `::test_a_release_that_was_never_published_cannot_be_restored`, `tests/test_parity_gate.py::test_a_restoration_rebuilds_recorded_inputs_without_parity`.

### 4. Republish under a new release id

Restore the live release itself:

```bash
python -m bbdp.pipelines restore-release --from-release <live release id>
```

This rebuilds the same inputs and publishes them as a new release (grants are reapplied by every publication).  For the rosters alone, `python -m bbdp.pipelines publish-rosters` (or `make publish-rosters`) publishes a new release with today's roster snapshots and everything else unchanged.

Expected and verification: as in operation 3, with `RESTORED_FROM_RELEASE_ID` naming the release that was live.

Tests: as in operation 3; `tests/test_gold_release.py::test_a_release_id_is_never_reused`.

### 5. Recover from an interrupted publication

When a publish or rollback stopped with an unclear outcome (a lost connection, an error during the swap, a killed process), run this before anything else:

```bash
python -m bbdp.pipelines release-status       # or: make release-status
```

It reads which release `GOLD` serves (it never assumes), revokes read access on `GOLD_STAGING` and verifies the revocation, and settles any release left `PREPARED`: `PUBLISHED` if `GOLD` serves it, otherwise `FAILED`.  Every publish and rollback runs the same settlement first.

Expected: output like `GOLD serves <id>; GOLD_STAGING holds <id> (SUPERSEDED), locked`.

```sql
SELECT COUNT(*) FROM OPS.RELEASE_HISTORY WHERE STATUS = 'PREPARED';   -- 0
SHOW GRANTS ON SCHEMA GOLD_STAGING;   -- usage only; no reader role holds SELECT on its tables
```

Tests: `tests/test_gold_release.py::test_an_ambiguous_failure_after_the_swap_is_confirmed_and_staging_locked`, `::test_a_failed_revoke_after_a_successful_swap_is_reported_and_settled_later`, `::test_a_release_left_prepared_by_a_crash_is_settled_from_what_gold_serves`, `::test_a_failure_before_the_swap_leaves_staging_unreadable`.

### Other recovery tasks

* Every load is idempotent for its batch or date: loads replace their own batch in one transaction, and gold is rebuilt from the reconciled batch.
* Rebuild roster history: `airflow dags backfill mlb_rosters_daily -s 2026-02-15 -e 2026-03-31` (the MLB Stats API serves rosters by date, so a backfill loads genuine historical snapshots).
* Seed the legacy database again: `python -m bbdp.legacy load` validates every file first and replaces all tables in one transaction; a failure leaves the previous contents in place.
* Time Travel on individual gold tables is not a substitute for these operations: after each swap the name `GOLD.<table>` refers to a different table, and restoring tables one at a time would mix releases.

## Access and secrets

* Pipelines authenticate with key pairs; private keys live in the secret store, never in the repository.
* The API uses a service user with two Snowflake roles: `BASEBALL_APP_READER` for general data and `BASEBALL_SCOUTING_READER`, used only for users with the `scouting` application role.
* Application access is granted in the identity provider (app roles `viewer`, `scouting`, `ops`, `assistant`), not in the API.  Review role assignments with the quarterly access review.
* Audit events (`"type":"audit"` in the API's log): `auth_failed`, `access_denied`, `scouting_read`, `ops_read`, `assistant_question`.  A burst of `auth_failed` from one address, or `access_denied` for `scouting`, is worth a look.
* After upgrading to migration V010 (`OPS.RELEASE_INPUTS` and the identifier columns), releases published earlier have no recorded inputs and cannot be restored with `restore-release`; rollback still works for the most recent one.  Load rosters before the next full build, or set `ROSTER_EXPECTED_TEAM_IDS=none`, because the roster completeness checks now gate full builds too.
* After upgrading to migration V009 (`OPS.RELEASE_HISTORY`), the live release is recorded on the next publish with kind `UNKNOWN` and no predecessor, so the first rollback is possible only after the first release published with history.
* After upgrading to migration V008, re-run `python -m bbdp.migrate account` (it creates `BASEBALL_SCOUTING_READER`) before `python -m bbdp.migrate up`, then publish a release so the new per-table grants apply.
* Quarterly: run `snowflake/ops/access_review.sql` and rotate keys.
