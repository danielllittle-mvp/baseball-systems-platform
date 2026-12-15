# 0003. Publish gold as one atomic release

## Context
Gold has more than a dozen tables that consumers read together: a standings page joins team summaries to franchises, and a player page joins seasons, careers, and identifiers.  Rebuilding tables in place exposes partial results during the build.  Promoting tables one at a time after the checks pass is better, but a failure partway through still leaves some tables on the new batch and others on the previous one, and even a successful promotion has a window in which versions are mixed.

## Decision
Publish gold as a complete release with a single atomic switch.

* Every gold table is built in `GOLD_STAGING` and checked there: data quality first, then parity with the legacy reports.  A build first drops `GOLD_STAGING.RELEASE`, so the schema is visibly an incomplete candidate until it is published.
* After the checks pass, the publish step verifies that every table is present, writes `DATA_FRESHNESS` and a `RELEASE` record carrying the release id (the batch id), records the release as `PREPARED` in `OPS.RELEASE_HISTORY`, grants read access to the candidate, and runs `ALTER SCHEMA GOLD_STAGING SWAP WITH GOLD`.
* The outcome is established from `GOLD.RELEASE`, never assumed from whether the swap statement returned.  Whatever happened, `GOLD_STAGING` is then locked: read access is revoked and the revocation is verified with `SHOW GRANTS`.  Before a failed swap, `GOLD_STAGING` holds the candidate that was just granted; after a swap, it holds the replaced release.  The history records `PUBLISHED` (and the previous release `SUPERSEDED`) or `FAILED`.  If even the outcome cannot be read, as after a lost connection, `release-status` settles it later, and every publish and rollback runs that settlement first.
* The replaced release remains in `GOLD_STAGING`, without read access, until the next build starts.  `rollback-gold` swaps it back, but only when the history shows that `GOLD_STAGING` holds exactly the release that was live before the current one and that it was published successfully.  A candidate whose publication failed, a release already rolled back, or a schema the next build has begun to overwrite is never promoted.
* Partial refreshes, such as the daily rosters, clone the live release into `GOLD_STAGING`, rebuild their tables, and publish by the same swap.  They skip parity, because the cloned tables already passed it and the rebuilt ones have no legacy report.  A single-slot Airflow pool serializes all releases.

## Revision (design review, December 2026)
The first implementation verified only the success path.  A failed swap left the candidate's read grants in place (DA-002), and a rollback after a failed swap promoted the release whose publication had failed (DA-001).  The failure handling and the release history above were added in response; both scenarios are regression tests in `tests/test_gold_release.py`, which also covers a failure after the swap took effect.

## Consequences
* Consumers see the previous release or the new one, never a mix, and every published table carries the same release id.  The API's cache never crosses releases: its keys carry the release id, the first database query after a publish clears it, and every response names its release (`X-Gold-Release`) so the web app reloads a page as a whole.
* A swap requires ownership of both schemas, so they are owned by the transformation role (migration V006).  Grants stay with each schema object through a swap, so read access is granted by the publish step after the checks pass instead of by future grants, which would expose unchecked candidates.
* `GOLD.RELEASE` moves with its schema in every swap, so it can say which release a schema holds but not whether that release was ever published.  `OPS.RELEASE_HISTORY` lives outside both schemas and is the authority for rollback (migration V009, design review DA-001).  A release found live without a history entry (published before V009) is recorded as such, with no known predecessor, so it cannot be rolled back; restore by re-running a batch instead.
* Rollback covers the most recent release until the next build begins.  Older states are restored by re-running the batch that produced them (bronze keeps every batch), subject to the reconciliation gate; otherwise the fix is forward, with a new batch.
* Objects that reference `GOLD` tables by name, such as views in other schemas, resolve to the new release after the swap.  Objects inside `GOLD` must be rebuilt in each candidate, which the gold SQL already does.
