# 0013. Record policy for legacy extracts, and unknown values

## Context
Silver resolved duplicate natural keys by keeping the last delivered row.  The choice was deterministic but silent: a repeated delivery and two contradictory statements of the same fact were treated alike, and nothing recorded that either had happened (data architecture review DATA-008).  Silver also converted statistics with `COALESCE(TRY_CAST(x AS INTEGER), 0)`, which merged three different conditions into zero: a recorded zero, a value the source never recorded (strikeouts, caught stealing and hit by pitch are blank for many early seasons), and text that failed to convert (DATA-004).

## Decision
* A staging step generated from the catalog (`bbdp/record_policy.py`) runs before the silver SQL and produces `SILVER.STG_<table>` with one valid row per natural key:

  | Condition | Treatment |
  |---|---|
  | Exact duplicate | One row kept; the repeat counted in `SILVER.RECORD_EXCEPTIONS` |
  | Same key, different values | Every version quarantined in `SILVER.RECORD_EXCEPTIONS` and left out; ERROR check |
  | Missing or non-numeric key part | Quarantined and left out; ERROR check |
  | Unexpected duplicate volume | WARN check (more than 100 repeated keys in a batch) |
  | Corrected record in a later batch | Version history kept by bronze, which is append-only by batch |

  Values are compared on every business column of the catalog, never on load metadata.  The vendor register gets an equivalent ERROR check for conflicting deliveries of a person.
* Silver keeps unknown values as NULL.  Gold applies defaults per metric, where a statistic's definition needs one, and documents each in the SQL: plate appearances and on-base percentage count unrecorded hit by pitch, sacrifice flies and sacrifice hits as zero, matching the legacy reports; every other statistic stays NULL.
* A generated ERROR check per legacy table counts numeric values that fail to convert, across every numeric column of the catalog, so a conversion failure is reported rather than becoming a NULL that reads as "not recorded".

## Consequences
* A conflicting record stops the release until a data steward resolves it at the source; nothing is published on a guess.  The quarantine table gives the steward the key, the number of versions and their source rows.
* Season and career totals for early seasons are NULL rather than zero where nothing was recorded, and keyed parity compares them correctly against the legacy reports, which have the same NULL semantics.
* Adding a table to the catalog brings it under the policy and the conversion check automatically.
