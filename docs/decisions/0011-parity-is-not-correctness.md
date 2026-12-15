# 0011. Migration parity and baseball correctness are validated separately

## Context
Legacy report parity ([decision 0002](0002-reconciliation-gates-the-build.md), `bbdp/parity.py`) gates every release: each legacy report must agree with its gold rebuild.  The design review identified two limits of that gate.

First, parity proves only that the migration reproduces the legacy numbers.  The legacy home run leaderboard ranks each stint separately, so a player traded away and back in one season can appear twice and rank below his true total (DA-004).  The gold rebuild contained the same logic, both systems agreed, and parity passed on a wrong result.

Second, the parity metrics were aggregates: row counts, totals and averages.  If one player's home runs were credited to another, every total would still match while both player records were wrong (DA-008).

## Decision
Validate migration fidelity and business correctness as separate concerns, in a hierarchy:

| Level | Validation | Where |
|---|---|---|
| 1 | Table availability | Publish step (every gold table present) |
| 2 | Record counts | Parity aggregates; source-to-bronze reconciliation |
| 3 | Aggregate statistical totals | Parity aggregates |
| 4 | Each season and each team-season | Keyed parity (`DETAIL_SPECS`) |
| 5 | Individual player-seasons | Keyed parity: every player-season in the three most recent seasons, and every multi-stint player-season in all seasons |
| 6 | Baseball business rules | Data quality checks (`bbdp/dq/checks.yml`), independent of the legacy reports |

* Keyed comparisons match rows on their keys and compare every value.  A missing or differing row blocks the release; the number of differing keys and up to 25 examples are recorded in `OPS.PARITY_RESULTS`.
* Business rules are written from the definition of each statistic, not from the legacy logic: a player appears once per team-season leaderboard, his leaderboard total equals the sum of his stints for that team, no player outside a leaderboard has more home runs than its last entry, season totals equal the sum of stints, a player's last team is the team of his final stint, and innings pitched use baseball notation consistent with outs recorded.  They are ERROR checks and block publication.
* Where gold deliberately corrects a legacy defect, the parity difference is approved in `ACCEPTED_DIFFERENCES` with the reason, approver and date, and the corrected logic is covered by business rules.  The home run leaderboard correction is the first such entry.

## Consequences
* A defect shared by both systems is caught by a business rule, and offsetting errors are caught by keyed comparisons, before the release is published.
* An approved difference silences only the named aggregate metrics of one report; the business rules continue to verify that report on every run.
* Player-level comparison is targeted rather than exhaustive: the recent seasons that consumers use most, and the multi-stint rows that carry the most migration risk.  Exhaustive row-level reconciliation of all history (about 115,000 player-seasons) is a possible later step, for example as a weekly job comparing row hashes.
* Each business rule is itself code that can be wrong.  Rules are kept simple, derived independently of the transformation they check, and covered by the Snowflake fixture tests, which include real traded players.
