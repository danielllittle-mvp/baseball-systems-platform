# 0001. Bronze, silver, and gold layers with text-only bronze

## Context
The legacy SQL Server database contains values that do not always match their declared meaning, and vendor feeds change without notice.  A load that fails on one bad value delays every consumer, and a load that silently coerces values hides the problem.

## Decision
Bronze stores every source column as text, with batch, file, row, and load-time metadata, and is append-only by batch.  Silver applies types with `TRY_CAST`, deduplicates, and conforms.  Gold contains consumer-ready tables only.

## Consequences
* Loads do not fail on content; data quality checks count values that failed to parse and point to the batch and source row.
* Any silver or gold table can be rebuilt from bronze without returning to the source.
* Bronze uses more storage than a typed copy, which is negligible at this volume.
