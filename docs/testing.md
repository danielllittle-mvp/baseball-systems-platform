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
| Failed gold publication | Previous complete release remains live; staging locked; outcome recorded | `tests/test_gold_release.py::test_any_failure_before_or_during_the_swap_leaves_gold_unchanged`, `::test_incomplete_candidate_is_never_published` |
| Failed report parity | Publication prevented | `tests/test_parity_gate.py::test_parity_mismatch_stops_the_release`, `::test_parity_runs_on_the_candidate_before_the_swap` |
| Repeated batch execution | No duplicate records; a failed or short re-run keeps the previous rows | `tests/test_bronze_loads.py::test_repeated_batch_execution_never_duplicates_rows`, `::test_a_failed_reload_keeps_the_previous_rows`, `::test_a_short_load_is_rolled_back` |
| Late vendor submission | Recorded as LATE and alerted once; the sensor waits without holding a worker | `tests/test_bronze_loads.py::test_a_late_vendor_feed_is_recorded_and_alerted_once`, `tests/test_dags.py::test_a_late_vendor_feed_triggers_the_lateness_alert` |
| Failed vendor replacement | Previously accepted feed preserved | `tests/test_bronze_loads.py::test_a_failed_vendor_replacement_keeps_the_accepted_feed`; invalid files: `tests/test_platform_units.py` (header, volume drop, quarantine) |
| Pitcher records 20 outs | Displays 6.2 IP | `app/web/src/__tests__/format.test.ts` (18, 19, 20, 21 outs); in gold: `tests/test_transforms_snowflake.py::test_innings_use_baseball_notation` |
| Rapid player searches | Latest search results displayed, even if an older response arrives last | `app/web/src/__tests__/hooks.test.tsx` |
| Snowflake unavailable | 503 with a meaningful message and retry hint (REST); `SERVICE_UNAVAILABLE` (GraphQL); other errors stay masked | `app/api/test/unavailable.test.ts` |
| New data published | Cached results refreshed; responses name their release; the web app reloads the page as a whole | `app/api/test/release-consistency.test.ts`, `app/api/test/release.test.ts`, `app/web/src/__tests__/release.test.ts` |

## Feature tests

| Feature | Expected behavior | Test |
|---|---|---|
| BSP-101: player comparison rules | Favorable values by direction; ties as displayed, missing values and playing time are never marked; only seasons both players played; age as of June 30 | `app/web/src/__tests__/compare.test.ts` |
| BSP-101: player comparison page | Select, replace and swap players; fall back to a common season and say so; explain unknown players and players with nothing in common | `app/web/src/__tests__/ComparePage.test.tsx` |
| BSP-101: scouting separation | Comparing players never reads a scouting report, so none is audited | `app/api/test/graphql.test.ts` (`the player comparison query returns profiles...`) |
| BSP-102: year-over-year performance changes | The two most recent seasons played, signed changes at displayed precision, lower-is-better metrics, workload as context, no change against an unrecorded value, skipped seasons and small samples named; arrows and words alongside color | `app/web/src/__tests__/changes.test.tsx` |
| BSP-103: enhanced leaderboards | Expanded and compact columns for hitters and pitchers; the ranking statistic marked; league ranks with shared ties that do not change when a column is sorted; qualification kept; rank and player columns fixed while scrolling | `app/web/src/__tests__/LeadersPage.test.tsx` |
| BSP-104: watchlist | Add and remove without duplicates; kept between sessions; identifiers only, per user; damaged storage ignored; refused storage tolerated; browser-local notice; profile links and latest OPS or ERA in one GraphQL request without scouting; two players compared; removal and confirmed clearing | `app/web/src/__tests__/watchlist.test.tsx` |
| BSP-105: age and derived statistics | Age on June 30 (birthday on and after the date); unknown birth date stated, not guessed; ISO, BB%, K%, HR%, BB/9 and K/BB at the application rounding; zero denominators and unrecorded inputs shown as a dash, never zero; header age, Age column and definitions on the player page | `app/web/src/__tests__/derived.test.tsx` |
| BSP-106: CSV export | Quoting of commas, quotation marks and line breaks; formula injection neutralized while numbers stay numeric; CRLF line ends and byte order mark; scouting columns refused and roster FV left out; displayed values as numbers and dashes as empty fields; identifiers in the file; rows in displayed sort order; leaderboard file follows the filters and is marked top N; comparison and watchlist files | `app/web/src/__tests__/csv.test.tsx` |
| Product review: resilience | One failed overview section or watchlist player leaves the rest of the page working; a failed GraphQL field is reported with its path and a failure is never shown as an absent player; "Try again" repeats a failed load; unknown addresses and players, and page errors, are shown inside the application | `app/web/src/__tests__/OverviewPage.test.tsx`, `watchlist.test.tsx`, `errors.test.tsx`, `routes.test.tsx`; `app/api/test/graphql-batching.test.ts` |
| Product review: presentation | Pitchers without an at-bat stay out of the batting table; wide tables scroll inside their cards on phones; the batting/pitching toggle only when both exist; Pythagorean wins to one decimal; a true minus for negative numbers | `app/web/src/__tests__/TeamPage.test.tsx`, `ui.test.tsx`, `derived.test.tsx`, `errors.test.tsx`, `format.test.ts` |
| Season-aware watchlist | Every player shown for one season; seasons offered are those someone listed played, newest first; batting and pitching metrics; players who did not play noted, never zero; season and view in the address; comparison opens on the season and view; CSV of the season shown | `app/web/src/__tests__/watchlist.test.tsx`, `csv.test.tsx` |
| Watchlist workload indicators | PA or IP beside the rates; small-sample flag below 100 PA or 20 innings, with its explanation, and none above; Small sample column in the CSV file | `app/web/src/__tests__/watchlist.test.tsx`; `app/web/src/__tests__/csv.test.tsx` |
| Saved research views | Named views store settings only, per user; the bare address saves what is on screen; opening restores the settings; same name replaces; delete; leaderboard and movers views kept apart; damaged data and unknown settings ignored; refused storage lasts for the visit and says so | `app/web/src/__tests__/savedViews.test.tsx` |
| Printable player summary | Generation date, reporting season, release and source; profile and identifiers; current and previous season lines and their change; career summary; no scouting information for a user with the scouting role; mounted only while printing, from the button or the browser's Print command | `app/web/src/__tests__/briefing.test.tsx` |
| Compare from leaderboards | Two ticked leaders open the comparison on the board's season and side; a third pick replaces the oldest; changing the statistic clears the picks | `app/web/src/__tests__/LeadersPage.test.tsx` |
| Performance movers | Consecutive-season changes equal the difference of the rounded values; one row per player and season; no change across a missed season; minimum playing time in both seasons; improving and declining order, with lower-is-better metrics reversed; parameter validation; before the tables are published, a 503 `not_published` answer and a plain message on the page, while other failures still show the error | `tests/test_transforms_snowflake.py::test_season_changes_compare_consecutive_seasons`; checks `gold_changes_*`; `app/api/test/movers.test.ts`; `app/web/src/__tests__/MoversPage.test.tsx` |

## Regression tests for the design review findings

| Finding | Expected behavior | Test |
|---|---|---|
| DA-001: rollback after a failed publication | The failed release is recorded `FAILED` and never promoted; rollback goes only to the release recorded as live before | `tests/test_gold_release.py::test_rollback_after_a_failed_swap_never_promotes_the_failed_release`, `::test_a_rolled_back_release_cannot_be_rolled_forward_again`, `::test_rollback_is_refused_when_the_live_release_has_no_recorded_predecessor` |
| DA-002: staging grants after a failed swap | `GOLD_STAGING` is locked and verified after failures before and after the swap; an ambiguous failure is confirmed from `GOLD.RELEASE` | `tests/test_gold_release.py::test_a_failure_before_the_swap_leaves_staging_unreadable`, `::test_an_ambiguous_failure_after_the_swap_is_confirmed_and_staging_locked`, `::test_a_failed_revoke_after_a_successful_swap_is_reported_and_settled_later`, `::test_a_release_left_prepared_by_a_crash_is_settled_from_what_gold_serves` |
| DA-003: last team of a traded player | Last team is the final stint's team; primary and current team are separate attributes | `tests/test_transforms_snowflake.py::test_last_team_follows_the_final_stint_not_the_most_games`; check `gold_last_team_is_latest_stint` |
| DA-004: team home run rankings | Stints with the same team are combined before ranking | `tests/test_transforms_snowflake.py::test_hr_leaders_combine_stints_with_the_same_team`; checks `gold_hr_leaders_*`; `tests/test_parity_gate.py::test_hr_leaderboard_correction_is_accepted_and_documented` |
| DA-005: freshness of roster-only releases | Lineage per table and source; cloned tables keep their source batch and dates | `tests/test_gold_release.py::test_roster_refresh_keeps_the_lineage_of_tables_it_did_not_rebuild`, `::test_full_build_lineage_names_every_source_of_every_table` |
| DA-006: roster identities across releases | Rosters resolve players through the candidate's `DIM_PLAYER`; roster releases run only candidate-only checks | Check `gold_current_roster_players_in_release`; `tests/test_platform_units.py::test_roster_releases_run_only_checks_that_read_the_candidate` |
| DA-007: responses spanning a publication | Multi-query responses come from one release, retried once, otherwise 503 | `app/api/test/release-consistency.test.ts` (`a player profile read across a publish...`, `a response that cannot be read from one release...`) |
| SR-005: failed release confirmation | A failed confirmation before or after a multi-query read is never certified with the release last observed; the API returns 503 with `Retry-After` | `app/api/test/release.test.ts` (`a timeout at the final confirmation...`), `app/api/test/release-consistency.test.ts` (`a profile whose final release confirmation times out...`) |
| DA-008: aggregated parity | Season, team-season and player-season comparisons catch offsetting errors | `tests/test_parity_gate.py::test_offsetting_player_errors_are_caught_although_every_total_matches`, `::test_a_row_missing_on_one_side_blocks` |

## Regression tests for the data architecture review findings

| Finding | Expected behavior | Test |
|---|---|---|
| DATA-001: historical restoration | A past release is rebuilt from its recorded inputs and published under a new release id with its original lineage; a batch is never re-extracted under an earlier id | `tests/test_gold_release.py::test_a_past_release_is_restored_as_a_new_release_with_its_original_lineage`, `::test_restoration_is_refused_when_an_input_is_no_longer_in_bronze`, `::test_a_release_id_is_never_reused`; `tests/test_parity_gate.py::test_a_restoration_rebuilds_recorded_inputs_without_parity`, `::test_a_batch_is_never_re_extracted_under_an_earlier_id`, `::test_an_extract_is_identified_by_the_moment_it_ran` |
| DATA-002: empty rosters | Empty rosters, missing clubs and duplicate memberships block the release; volume, staleness and unresolved players warn | `tests/test_inputs_and_policy.py::test_completeness_is_checked_not_only_integrity`, `::test_roster_inputs_record_every_expected_club_including_missing_ones` |
| DATA-003: empty leaderboards | Leaderboards are compared with an independent computation in both directions | Check `gold_hr_leaders_match_expected`; `tests/test_inputs_and_policy.py::test_completeness_is_checked_not_only_integrity` |
| DATA-004: unknown as zero | Silver keeps NULL; numeric conversion is checked for every numeric column | `tests/test_inputs_and_policy.py::test_silver_never_turns_unknown_statistics_into_zero`, `::test_numeric_conversion_is_checked_for_every_numeric_column` |
| DATA-005: roster loads | A failed reload keeps the previous snapshot | `tests/test_inputs_and_policy.py::test_a_failed_roster_reload_keeps_the_previous_snapshot` |
| DATA-006: mixed-date rosters | Lineage gives the date range, input counts and completion status | `tests/test_gold_release.py::test_mixed_date_rosters_are_described_not_averaged`; `tests/test_inputs_and_policy.py::test_roster_and_vendor_sql_read_the_recorded_inputs_not_the_newest_data` |
| DATA-007: derived lineage | Upstream dependencies are listed and checked against the SQL | `tests/test_gold_release.py::test_derived_tables_name_their_upstream_dependencies`; `tests/test_inputs_and_policy.py::test_dependency_catalog_matches_the_gold_sql` |
| DATA-008: duplicates and conflicts | Exact repeats counted, conflicts and invalid keys quarantined and blocking | `tests/test_inputs_and_policy.py::test_every_legacy_table_goes_through_the_record_policy`, `::test_silver_reads_policy_staging_tables_not_last_row_wins`, `::test_conflicts_and_invalid_keys_block_the_release`; `tests/test_transforms_snowflake.py::test_record_policy_finds_no_conflicts_in_the_fixtures` |

## Regression tests for the DevOps review findings

| Finding | Expected behavior | Test |
|---|---|---|
| DEVOPS-001: installation fails on macOS | `make doctor` and the `make setup` preflight detect a platform without a `pymssql` wheel and name the missing FreeTDS headers or compiler before pip runs | `tests/test_doctor.py::test_the_reviewers_mac_is_diagnosed_before_pip_runs`, `::test_macos_15_installs_the_prebuilt_wheel`, `::test_intel_and_apple_silicon_follow_the_same_macos_rule`, `::test_old_linux_needs_freetds_and_python_headers`, `::test_doctor_uses_only_the_standard_library`; CI job `deployment` runs the preflight on a clean runner |
| DEVOPS-002: incomplete Azure deployment | Every resource scripted; templates render with every secret defined; the whole deployment runs in dry-run mode; nginx upstream configurable per environment | `tests/test_deploy_assets.py::test_the_whole_deployment_runs_in_dry_run_mode`, `::test_app_templates_are_complete`, `::test_api_is_internal_and_verifies_v2_tokens`, `::test_web_proxies_to_the_api_app_by_name`, `::test_nginx_upstream_is_configurable_per_environment`; CI job `images` runs `nginx -t` in the web image; `shellcheck` in CI job `deployment` |
| DEVOPS-003: Airflow image without the application | The image contains the project and its build fails if a DAG does not import | `tests/test_deploy_assets.py::test_airflow_image_is_self_contained`, `::test_the_image_contains_everything_the_code_reads`; CI job `images` builds the image and runs the pipelines CLI in it |
| DEVOPS-004: recovery instructions conflict with the code | Five distinct recovery operations, each with expected results and verification queries; documented commands, Make targets and cited tests exist | `tests/test_operations_docs.py::test_every_documented_pipeline_command_exists`, `::test_every_documented_make_target_exists`, `::test_every_cited_test_exists`, `::test_recovery_commands_reach_the_documented_operation` |

## Conventions

* A defect fix comes with a test that fails without the fix.
* Tests that need a server use a fake that models the behavior under test (row counts, transactions, schema swaps, release ids), and the Snowflake end-to-end suite exercises the same paths on Snowflake itself.
* API tests replay recorded query results; a query with no recording fails, so changed SQL cannot pass unnoticed.  Refresh with `npm run test:record` against Snowflake.
