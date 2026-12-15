# 0003. Publish gold by zero-copy clone after data quality checks

## Context
Rebuilding gold tables in place exposes consumers to partial results during the build and to bad results when checks fail afterward.

## Decision
Build every gold table in `GOLD_STAGING`, run the data quality checks there, and only if no ERROR-severity check fails, publish each table with `CREATE OR REPLACE TABLE GOLD.<t> CLONE GOLD_STAGING.<t>`.

## Consequences
* Consumers see either the previous complete build or the new complete build.
* Cloning uses no compute and no additional storage until data diverges.
* Publishing is per table rather than one atomic switch; the window is seconds, and a failure mid-publish is repaired by re-running the publish step.
* Time Travel provides rollback to a previous version.
