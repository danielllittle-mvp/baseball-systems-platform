# 0003. Publish gold as one atomic release

## Context
Gold has more than a dozen tables that consumers read together: a standings page joins team summaries to franchises, and a player page joins seasons, careers, and identifiers.  Rebuilding tables in place exposes partial results during the build.  Promoting tables one at a time after the checks pass is better, but a failure partway through still leaves some tables on the new batch and others on the previous one, and even a successful promotion has a window in which versions are mixed.

## Decision
Publish gold as a complete release with a single atomic switch.

* Every gold table is built in `GOLD_STAGING` and checked there: data quality first, then parity with the legacy reports.  A build first drops `GOLD_STAGING.RELEASE`, so the schema is visibly an incomplete candidate until it is published.
* After the checks pass, the publish step verifies that every table is present, writes `DATA_FRESHNESS` and a `RELEASE` record carrying the release id (the batch id), grants read access to the candidate, and runs `ALTER SCHEMA GOLD_STAGING SWAP WITH GOLD`.  It then verifies that `GOLD.RELEASE` names the new release.
* The replaced release remains in `GOLD_STAGING`, without read access, until the next build starts.  `rollback-gold` swaps it back; rollback is refused once a newer build has begun.
* Partial refreshes, such as the daily rosters, clone the live release into `GOLD_STAGING`, rebuild their tables, and publish by the same swap.  They skip parity, because the cloned tables already passed it and the rebuilt ones have no legacy report.  A single-slot Airflow pool serializes all releases.

## Consequences
* Consumers see the previous release or the new one, never a mix, and every published table carries the same release id.  The API's cache never crosses releases: its keys carry the release id, the first database query after a publish clears it, and every response names its release (`X-Gold-Release`) so the web app reloads a page as a whole.
* A swap requires ownership of both schemas, so they are owned by the transformation role (migration V006).  Grants stay with each schema object through a swap, so read access is granted by the publish step after the checks pass instead of by future grants, which would expose unchecked candidates.
* Rollback covers the most recent release until the next build begins.  Older states are restored by re-running the batch that produced them (bronze keeps every batch), subject to the reconciliation gate; otherwise the fix is forward, with a new batch.
* Objects that reference `GOLD` tables by name, such as views in other schemas, resolve to the new release after the swap.  Objects inside `GOLD` must be rebuilt in each candidate, which the gold SQL already does.
