# Runbook

Operating procedures for the platform: the scheduled pipelines, the application and API, Snowflake, Airflow and the containers they run in.  The runbook is written so that an engineer who did not build the platform can diagnose and recover it without the original developer.  Each procedure states how to confirm the cause, what to do, and how to verify the recovery.

Every pipeline run writes to `OPS.PIPELINE_RUNS` and `OPS.STEP_RUNS`, and every API request writes one JSON line to the API's log; start there, or on the application's Data health page (users with the `ops` role).

## Where to start

| Symptom | Section |
|---|---|
| An alert names a gate (reconciliation, data quality, parity) or the vendor feed | [Pipeline alerts](#alert-reconciliation-mismatch), below the schedule |
| The application shows an error, does not load, or returns 5xx responses | [Application and API failures](#application-and-api-failures) |
| Errors mention Snowflake, a warehouse, a resource monitor or a network policy | [Snowflake connectivity and credit exhaustion](#snowflake-connectivity-and-credit-exhaustion) |
| Users cannot sign in, receive 401 or 403, or cannot see a page they should | [Authentication and authorization](#authentication-and-authorization) |
| No pipeline runs are starting, or tasks stay queued | [Airflow scheduler failures](#airflow-scheduler-failures) |
| Data is out of date, or a season, team or player is missing | [Stale or missing data](#stale-or-missing-data) |
| A container stopped, restarts repeatedly, or will not start | [Container recovery](#container-recovery) |
| The latest release is wrong, or a publication was interrupted | [Recovery operations](#recovery-operations) |
| A key, secret or password is due to expire or may be exposed | [Credential rotation](#credential-rotation) |

In every case, record what was observed, what was done and when, in the incident notes, and finish with [Health checks and recovery verification](#health-checks-and-recovery-verification).

## Health checks and recovery verification

Check from the outside in: each layer depends on the ones below it.

| Layer | Check | Healthy result |
|---|---|---|
| Every configured layer | `make smoke` (with `AUTH_MODE=oidc`: `API_TOKEN=<token> make smoke`) | `PASS` for each layer; `SKIP` only for layers that are deliberately not configured |
| API process | `curl -s http://localhost:4000/api/health` | `{"status":"ok"}`.  This confirms the process only; it does not query Snowflake. |
| API to Snowflake | `curl -s -D - -o /dev/null http://localhost:8080/api/config` (locally, `AUTH_MODE=none`) | HTTP 200 and an `X-Gold-Release` header naming the live release |
| Published data | `SELECT RELEASE_ID, KIND FROM GOLD.RELEASE;` | One row, the release you expect |
| Pipelines | `SELECT PIPELINE, STATUS, STARTED_AT FROM OPS.PIPELINE_RUNS ORDER BY STARTED_AT DESC LIMIT 10;` | The latest run of each pipeline `SUCCEEDED` on its schedule |
| Airflow scheduler | `docker compose exec airflow airflow jobs check --job-type SchedulerJob` | `Found one alive job.` |
| Azure deployment | `deploy/azure/verify.sh` ([deploy-azure.md](deploy-azure.md#verify)) | `All checks passed.` |

A recovery is complete when the health checks for every affected layer pass, the application shows the expected release (its `X-Gold-Release` header, or the Data health page), the next scheduled pipeline run succeeds, and no new alerts have fired.  Record the verification with the incident notes.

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

## Application and API failures

The web app (nginx) serves the pages and passes `/api/` requests to the API, which reads Snowflake GOLD.  The API logs one JSON line per request (`method`, `path`, `status`, `ms`, `user`) and one line for each server error, with its cause.

```bash
docker compose logs --tail 200 api            # locally
docker compose logs --tail 200 web
```

In Azure, query the logs in Log Analytics ([deploy-azure.md](deploy-azure.md#monitoring)), or `az containerapp logs show -g <rg> -n baseball-api --tail 100`.

| Response | Meaning | Action |
|---|---|---|
| Page does not load; connection refused | The web container is not running | [Container recovery](#container-recovery) |
| 502 or 504 from nginx | The API container is down, restarting, or did not answer in time | Check the API container and its log; then [Container recovery](#container-recovery) |
| 401 or 403 | Authentication or authorization | [Authentication and authorization](#authentication-and-authorization) |
| 503, `Retry-After: 30`, "The data warehouse is temporarily unavailable" | The API could not reach Snowflake (no connection, or a network error) | [Snowflake connectivity and credit exhaustion](#snowflake-connectivity-and-credit-exhaustion) |
| 503, `Retry-After: 1`, "The data was republished while this request was answered" | GOLD was published twice during one request | None; it is safe to retry.  Persistent occurrences mean releases are being published in a loop; check `OPS.RELEASE_HISTORY`. |
| 503, `Retry-After: 5`, "The data release could not be confirmed" | The release check before or after a multi-query read failed, so the response was refused rather than possibly mixed | The log line `release confirmation failed` gives the cause; usually Snowflake connectivity |
| 500, "Internal server error" | An unexpected error; the log line with the request's path gives the message | A query that ran longer than the app warehouse's two-minute statement timeout was cancelled: see the query in Snowflake's query history.  Otherwise, a defect: record the path and log line, and open an issue. |
| Data looks old | The API serves the published release; the release is old | [Stale or missing data](#stale-or-missing-data) |

The API caches slow-changing responses for up to five minutes, in its own memory, and never across releases.  Restarting the API clears the cache, but it is rarely needed: a new release clears it automatically.  The AI assistant is optional: when `ANTHROPIC_API_KEY` is unset, the assistant is hidden and its endpoint returns 503 "The assistant is not configured"; when the key is invalid, only assistant requests fail.  The rest of the application is unaffected either way.

## Snowflake connectivity and credit exhaustion

**Symptoms:** the API returns 503 "temporarily unavailable", pipeline steps fail with connection or authentication errors, or queries fail with an error naming the resource monitor `BASEBALL_MONTHLY_RM` or a suspended warehouse.  Consumers keep reading the last published release as long as Snowflake answers; a failed pipeline never publishes a partial release.

1. **Is Snowflake itself available?**  Check https://status.snowflake.com for the account's region.  If there is an incident, wait for it to clear; the API recovers by itself, and pipelines can be rerun for the same logical date ([Recovery operations](#1-retry-a-failed-execution)).
2. **Can the service users connect?**  The error text identifies the cause:
   * `JWT token is invalid`: the private key does not match the public key registered for the user, or `SNOWFLAKE_ACCOUNT` is not in `<orgname>-<accountname>` form.  Compare fingerprints: `DESC USER <user>` shows `RSA_PUBLIC_KEY_FP`, and `openssl rsa -in <key>.p8 -pubout -outform DER | openssl dgst -sha256 -binary | openssl enc -base64` prints the private key's (prefix `SHA256:`).
   * `IP ... is not allowed to access Snowflake`: a network policy blocks the caller.  In Azure, the policy must include the NAT gateway's `EGRESS_IP` ([deploy-azure.md](deploy-azure.md#deploy)).
   * `User temporarily locked` or `disabled`: as `ACCOUNTADMIN`, `ALTER USER <user> SET MINS_TO_UNLOCK = 0` or `SET DISABLED = FALSE`, after confirming why it happened.
3. **Is a warehouse suspended by the resource monitor?**
   ```sql
   SHOW RESOURCE MONITORS LIKE 'BASEBALL_MONTHLY_RM';   -- CREDIT_QUOTA, USED_CREDITS, REMAINING_CREDITS
   SHOW WAREHOUSES LIKE 'BASEBALL_%';                   -- STATE, RESOURCE_MONITOR
   ```
   The monitor notifies at 75 percent of the monthly quota, suspends the three platform warehouses at 100 percent once running queries finish, and suspends them immediately at 110 percent.  **The application and the pipelines share the quota**, so exhausting it stops both.

**Responding to credit exhaustion:**

1. Find what consumed the credits: `snowflake/ops/cost_monitoring.sql` attributes them by warehouse and by query tag (`bbdp` for pipelines).  A loop of failing and retried builds, an unusually large backfill, or a warehouse resized and not returned are the usual causes; stop the cause first (pause the DAG, cancel the query with `SELECT SYSTEM$CANCEL_QUERY('<query id>')`).
2. Decide, with whoever owns the Snowflake budget, whether to wait for the monthly reset or to raise the quota.  Raising it is an `ACCOUNTADMIN` action and should be recorded:
   ```sql
   ALTER RESOURCE MONITOR BASEBALL_MONTHLY_RM SET CREDIT_QUOTA = <credits>;
   ALTER WAREHOUSE BASEBALL_APP_WH RESUME IF SUSPENDED;      -- application reads first
   ```
   The other warehouses resume automatically on their next query.  Change the quota in `snowflake/account/A001__roles_warehouses_monitors.sql` too, through a reviewed pull request, if the new value is permanent.
3. Verify: the API health checks pass, and the next pipeline run succeeds.

## Authentication and authorization

**Application sign-in** (`AUTH_MODE=oidc`).  The API verifies every request's token itself: its signature against the identity provider's keys (`OIDC_JWKS_URI`), its issuer (`OIDC_ISSUER`), its audience (`OIDC_AUDIENCE`) and its expiry.  Each refusal writes an audit event to the API's log with a reason:

```bash
docker compose logs api | grep '"type":"audit"' | grep -E 'auth_failed|access_denied' | tail -20
```

| Observation | Cause and action |
|---|---|
| 401, audit `auth_failed`, reason `missing token` | The request carried no token.  In Azure, the user's session holds no access token for the API: grant admin consent and check the login scope ([deploy-azure.md](deploy-azure.md#sign-in-and-roles-microsoft-entra-id)); the user then signs out and in again. |
| 401, audit `auth_failed` with a token error (for example expired, or an audience or issuer mismatch) | An expired session: sign in again.  A mismatch after a configuration change: with Entra ID version 2 tokens, `OIDC_AUDIENCE` is the API registration's application (client) id and `OIDC_ISSUER` is `https://login.microsoftonline.com/<tenant>/v2.0`. |
| 401 for everyone at once | The API cannot fetch the signing keys from `OIDC_JWKS_URI` (network or configuration), or the identity provider rotated keys and the URI is wrong.  The audit reasons say which. |
| 403, audit `access_denied` | The user lacks the application role.  Roles are assigned in the identity provider (app roles `viewer`, `scouting`, `ops`, `assistant`), not in the API; assign the role and have the user sign in again.  If roles arrive under another claim or with other names, set `OIDC_ROLE_CLAIM` or `ROLE_MAP`. |
| The API refuses to start with `AUTH_MODE=none` | Deliberate: unauthenticated mode is allowed only on a loopback address, or with `ALLOW_UNAUTHENTICATED=local-only` where the port is published on localhost alone (as in `docker-compose.yml`).  Never set it on a shared or deployed host. |
| A page or menu item is missing | The web app hides what the user's roles do not allow (for example, Data health without `ops`).  Check `/api/config`, which lists the user's roles. |

**Snowflake service users** authenticate with key pairs; see step 2 of [Snowflake connectivity](#snowflake-connectivity-and-credit-exhaustion) for the errors and checks.  Scouting data is read through a separate Snowflake role (`BASEBALL_SCOUTING_READER`); if scouting users see no scouting data while other pages work, check that the API's service user still holds that role (`SHOW GRANTS TO USER BASEBALL_APP_SVC`).

## Airflow scheduler failures

**Symptoms:** scheduled runs do not start, tasks remain `queued` or `scheduled`, or the Airflow page reports that the scheduler does not appear to be running.  While pipelines are not running, consumers keep reading the last published release; the risk is staleness, not inconsistency.

1. **Is the scheduler alive?**
   ```bash
   docker compose exec airflow airflow jobs check --job-type SchedulerJob     # locally
   az containerapp logs show -g <rg> -n baseball-airflow-scheduler --tail 100  # Azure
   ```
2. **Do the DAGs load?**  `docker compose exec airflow airflow dags list-import-errors` must list none.  A DAG that fails to import does not run; fix the code and redeploy (the deployed image refuses to build with an import error).
3. **Are the DAGs paused?**  `airflow dags list` shows `is_paused`.  Recreating the local Airflow container resets its metadata, which pauses the DAGs again; unpause them in the UI or with `airflow dags unpause <dag_id>`.
4. **Is the pool present?**  Tasks that publish releases use the single-slot `gold_release` pool.  `airflow pools list` must show it; if not, `airflow pools set gold_release 1 "One GOLD release at a time"`.
5. **Restart the scheduler:**
   ```bash
   docker compose --profile platform restart airflow                          # locally; keeps run history
   az containerapp revision restart -g <rg> -n baseball-airflow-scheduler \
     --revision $(az containerapp show -g <rg> -n baseball-airflow-scheduler --query properties.latestRevisionName -o tsv)
   ```
   In Azure, if the scheduler cannot reach its metadata database, check the PostgreSQL server's state in the portal and that its firewall still allows the environment's egress IP.
6. **Catch up.**  `legacy_migration_daily` and `mlb_rosters_daily` do not catch up missed days (`catchup=False`): the next scheduled run extracts the current state, which is what they need.  Trigger one now if the next run is too far away.  `vendor_register_feed` catches up (`catchup=True`), so missed dates run once the scheduler is back.  Roster history for missed days can be loaded with a backfill ([Other recovery tasks](#other-recovery-tasks)).

Verify: the scheduler check passes, and the triggered or next scheduled run of each DAG succeeds (`OPS.PIPELINE_RUNS`).

## Stale or missing data

Each published release records what it was built from.  The expected freshness follows the [daily schedule](#daily-schedule-utc): legacy data as of the latest SQL Server nightly load, the identifier register of the day, and the 40-man rosters of the day.  The data quality check `gold_rosters_stale` warns when the newest roster snapshot in a release is more than two days old.

1. **What does the live release contain, and when was it published?**
   ```sql
   SELECT f.TABLE_NAME, f.SOURCE, f.SOURCE_EFFECTIVE_DATE, f.COMPLETION_STATUS, f.OUTSTANDING_INPUTS,
          f.RELEASE_ID, h.PUBLISHED_AT
   FROM GOLD.DATA_FRESHNESS f JOIN OPS.RELEASE_HISTORY h ON h.RELEASE_ID = f.RELEASE_ID
   ORDER BY f.SOURCE_EFFECTIVE_DATE;
   ```
2. **Did the pipelines run?**
   ```sql
   SELECT PIPELINE, STATUS, BATCH_ID, STARTED_AT, MESSAGE FROM OPS.PIPELINE_RUNS
   WHERE STARTED_AT > DATEADD('day', -3, CURRENT_TIMESTAMP()) ORDER BY STARTED_AT DESC;
   ```
3. Then:

| Finding | Cause and action |
|---|---|
| No recent runs | The scheduler is not running, or the DAGs are paused: [Airflow scheduler failures](#airflow-scheduler-failures) |
| Recent runs `FAILED` | The run's `MESSAGE` and the alert name the gate or step; follow that alert's section above.  The previous release stays live until a run succeeds. |
| Runs `SUCCEEDED`, but legacy data is old | SQL Server's own nightly loads had not finished when the extract ran.  Confirm with the source system's owner, then rerun `legacy_migration_daily` for the date. |
| `COMPLETION_STATUS = 'PARTIAL'` for rosters | Some clubs' rosters were not received (`OUTSTANDING_INPUTS`).  Rerun `mlb_rosters_daily`, then `python -m bbdp.pipelines publish-rosters`. |
| Identifier register older than a day | The vendor file is late or was quarantined: the vendor feed sections above. |
| A player is missing from a page | The player may be quarantined by identifier reconciliation (Data health page, identifier exceptions), or a value was not recorded at the source and is shown as a dash by design ([decision 0013](decisions/0013-record-policy-and-unknown-values.md)). |
| The application shows no data at all | No release has been published (`GOLD.RELEASE` is empty): run the pipeline, or check that the API reads the right database (`SNOWFLAKE_DATABASE`). |

Verify: after the rerun, the freshness query shows the new dates and release, and the application's `X-Gold-Release` header names that release.

## Container recovery

**Locally** (Docker Compose):

```bash
docker compose --profile platform --profile app ps          # state and health of every container
docker compose logs --tail 100 <service>                    # api, web, sqlserver or airflow
docker compose --profile app restart                        # restart without changes
docker compose --profile app up --build --detach            # recreate after a change to .env, code or images
```

The same commands with `--profile platform` apply to SQL Server and Airflow.  Restarting keeps everything.  Recreating the Airflow container (an `up` after a configuration change, or a `down`) discards local Airflow's run history and admin password; the platform's data is unaffected.  SQL Server's database is kept in the `mssql-data` volume unless the volume itself is removed.

| Observation | Cause and action |
|---|---|
| A container exits immediately | Its log names the reason.  SQL Server: `MSSQL_SA_PASSWORD` does not meet the password policy, or Rosetta emulation is off on Apple silicon.  API: a missing or unreadable private key file (`SNOWFLAKE_APP_PRIVATE_KEY_PATH`). |
| A container restarts repeatedly | Read the log before restarting again.  A restart does not fix a configuration error. |
| `port is already allocated` | Another process uses the port (1433, 4000, 8080 or 8081); `make doctor` reports which. |
| The host ran out of disk | `docker system df` shows usage; `docker image prune` removes unused images.  Do not remove volumes unless the legacy database can be reloaded (`make legacy`). |

**In Azure** (Container Apps):

| Observation | Action |
|---|---|
| An app is unhealthy or stopped | `az containerapp logs show -g <rg> -n <app> --tail 100`, then restart its latest revision: `az containerapp revision restart -g <rg> -n <app> --revision <name>` (`az containerapp revision list -g <rg> -n <app> -o table` lists them) |
| A new revision fails after a deployment | Roll back the application: `deploy/azure/rollback.sh <previous tag>` ([deploy-azure.md](deploy-azure.md#roll-back)) |
| Image pull failures | The apps' managed identity has lost `AcrPull`, or the image tag is not in the registry; rerun the `roles` step, or deploy an existing tag |
| Secret reference failures | The identity has lost `Key Vault Secrets User`, or the secret was deleted; rerun the `roles` or `secrets` step |

Verify with `deploy/azure/verify.sh` and the [health checks](#health-checks-and-recovery-verification).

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

## Credential rotation

Rotate every credential on its schedule, immediately when it may have been exposed (committed, pasted into a ticket, or held by someone who has left), and whenever its owner changes.  Rotate one credential at a time and verify before moving to the next.

| Credential | Where it is used | Schedule |
|---|---|---|
| Snowflake key pairs: your engineer user, `BASEBALL_APP_SVC`, the pipeline service user, `BASEBALL_CI_SVC` | `.env` paths and Docker secrets locally; Key Vault secrets `snowflake-app-key` and `snowflake-engineer-key` in Azure; the GitHub secret `SNOWFLAKE_CI_PRIVATE_KEY` | Quarterly, with the access review |
| Entra ID client secret of the web registration | Container Apps authentication (`microsoft-provider-authentication-secret`) | Before it expires (one year) |
| Token store SAS URL | Container Apps token store | Before `TOKEN_STORE_SAS_EXPIRY` in `.state.env` (one year) |
| SQL Server password | `MSSQL_SA_PASSWORD` locally; Key Vault secret `mssql-password` in Azure | Per the club's policy for the legacy server |
| Airflow Fernet and webserver secret keys | Key Vault secrets `airflow-fernet-key` and `airflow-webserver-secret` (Azure) | When exposed, or per policy |
| Anthropic API key | `ANTHROPIC_API_KEY` in `.env` | When exposed, or per policy |

### Snowflake key pairs (no downtime)

Snowflake accepts two public keys per user, so a new key can be put in place before the old one is removed.

1. Generate a new key pair, as in [installation step 7](installation.md#7-create-snowflake-credentials-key-pairs).
2. Register the new public key in the free slot (as `ACCOUNTADMIN`; `DESC USER <user>` shows which of `RSA_PUBLIC_KEY` and `RSA_PUBLIC_KEY_2` is in use):
   ```sql
   ALTER USER <user> SET RSA_PUBLIC_KEY_2 = '<contents of the new .pub file>';
   ```
3. Put the new private key where the user's key is read, then restart the consumer:
   * locally, replace the file named in `.env` and recreate the containers (`docker compose --profile app up --detach`, and the same for `platform`);
   * in Azure, `az keyvault secret set --vault-name <vault> -n snowflake-app-key --file <new .p8>` (or `snowflake-engineer-key`), then restart the app's latest revision so it reads the new version;
   * for CI, replace the `SNOWFLAKE_CI_PRIVATE_KEY` secret with the whole new key file and run the workflow on demand.
4. Verify that the consumer connects (the health checks; for CI, the Snowflake job).
5. Remove the old key: `ALTER USER <user> UNSET RSA_PUBLIC_KEY;` (or `RSA_PUBLIC_KEY_2`, whichever holds the old key), and delete the old private key file.

### Other credentials

* **Entra ID client secret and token store SAS:** rerun the `auth` step (`deploy/azure/deploy.sh auth`), which adds a new client secret and issues a new SAS.  Users may need to sign in again.  Remove the old client secret from the web registration afterwards (Certificates and secrets).
* **SQL Server password:** changing `MSSQL_SA_PASSWORD` in `.env` does not change the password of an existing database; SQL Server reads it only when the volume is first created.  Change it in SQL Server first (`docker compose exec sqlserver /opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -P '<current>' -Q "ALTER LOGIN sa WITH PASSWORD = '<new>'"`), then update `.env` and recreate the Airflow container.  In Azure, update the `mssql-password` secret after the legacy server's password has been changed, then restart the scheduler.
* **Airflow Fernet key:** Airflow encrypts stored connections with it, so a replacement must be introduced alongside the old key: set the secret to `<new>,<old>`, restart the scheduler, run `airflow rotate-fernet-key`, then set it to `<new>` alone and restart again.
* **Anthropic API key:** create a new key in the Anthropic console, update `ANTHROPIC_API_KEY`, recreate the API container, confirm the assistant answers, and revoke the old key.

Record each rotation (credential, date, who) with the access review.

## Access and secrets

* Pipelines authenticate with key pairs; private keys live in the secret store, never in the repository.
* The API uses a service user with two Snowflake roles: `BASEBALL_APP_READER` for general data and `BASEBALL_SCOUTING_READER`, used only for users with the `scouting` application role.
* Application access is granted in the identity provider (app roles `viewer`, `scouting`, `ops`, `assistant`), not in the API.  Review role assignments with the quarterly access review.
* Audit events (`"type":"audit"` in the API's log): `auth_failed`, `access_denied`, `scouting_read`, `ops_read`, `assistant_question`.  A burst of `auth_failed` from one address, or `access_denied` for `scouting`, is worth a look.
* After upgrading to migration V010 (`OPS.RELEASE_INPUTS` and the identifier columns), releases published earlier have no recorded inputs and cannot be restored with `restore-release`; rollback still works for the most recent one.  Load rosters before the next full build, or set `ROSTER_EXPECTED_TEAM_IDS=none`, because the roster completeness checks now gate full builds too.
* After upgrading to migration V009 (`OPS.RELEASE_HISTORY`), the live release is recorded on the next publish with kind `UNKNOWN` and no predecessor, so the first rollback is possible only after the first release published with history.
* After upgrading to migration V008, re-run `python -m bbdp.migrate account` (it creates `BASEBALL_SCOUTING_READER`) before `python -m bbdp.migrate up`, then publish a release so the new per-table grants apply.
* Quarterly: run `snowflake/ops/access_review.sql` and rotate the Snowflake keys ([Credential rotation](#credential-rotation)).
