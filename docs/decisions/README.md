# Architecture decision records

| # | Decision | Status |
|---|---|---|
| [0001](0001-layered-bronze-silver-gold.md) | Bronze, silver, and gold layers with text-only bronze | Accepted |
| [0002](0002-reconciliation-gates-the-build.md) | Source-to-target reconciliation gates the build | Accepted |
| [0003](0003-atomic-gold-releases.md) | Publish gold as one atomic release | Accepted |
| [0004](0004-player-id-reconciliation-policy.md) | One-to-one identifier matching; never publish uncertain ids | Accepted |
| [0005](0005-sql-tested-on-snowflake.md) | Transformation SQL is tested on Snowflake | Accepted |
| [0006](0006-graphql-alongside-rest.md) | GraphQL alongside REST over one repository | Accepted |
| [0007](0007-ai-assistant-uses-tools-not-sql.md) | The AI assistant calls validated tools and never writes SQL | Accepted |
| [0008](0008-plain-sql-and-python-over-a-framework.md) | Plain SQL and Python for transformations | Accepted |
| [0009](0009-api-reads-snowflake-directly.md) | The API reads Snowflake directly | Accepted |
| [0010](0010-authentication-roles-and-scouting-separation.md) | Authentication, roles, and separation of scouting data | Accepted |
| [0011](0011-parity-is-not-correctness.md) | Migration parity and baseball correctness are validated separately | Accepted |
| [0012](0012-release-inputs-and-identifiers.md) | Release inputs and separate identifiers | Accepted |
| [0013](0013-record-policy-and-unknown-values.md) | Record policy for legacy extracts, and unknown values | Accepted |
