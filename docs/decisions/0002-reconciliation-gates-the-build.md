# 0002. Source-to-target reconciliation gates the build

## Context
During a migration, consumers must be able to trust that Snowflake holds exactly what the legacy system holds.  Row counts alone miss truncated or misparsed values.

## Decision
After each load, compare row counts and sums of key measures by season between SQL Server and the batch in bronze, and record every comparison in `OPS.RECONCILIATION_RESULTS`.  Any mismatch fails the run before silver is touched, and the task does not retry.

## Consequences
* A bad load can never reach gold; consumers keep the last good version.
* The comparison history is the evidence for cutover sign-off.
* An extract that overlaps a legacy load in progress fails reconciliation; the runbook covers the re-run.
