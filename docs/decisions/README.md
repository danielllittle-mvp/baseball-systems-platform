# Architecture decision records

| # | Decision | Status |
|---|---|---|
| [0001](0001-layered-bronze-silver-gold.md) | Bronze, silver, and gold layers with text-only bronze | Accepted |
| [0002](0002-reconciliation-gates-the-build.md) | Source-to-target reconciliation gates the build | Accepted |
| [0003](0003-blue-green-gold-publish.md) | Publish gold by zero-copy clone after data quality checks | Accepted |
| [0004](0004-player-id-reconciliation-policy.md) | One-to-one identifier matching; never publish uncertain ids | Accepted |
| [0005](0005-sql-tested-on-snowflake.md) | Transformation SQL is tested on Snowflake | Accepted |
| [0006](0006-graphql-alongside-rest.md) | GraphQL alongside REST over one repository | Accepted |
| [0007](0007-ai-assistant-uses-tools-not-sql.md) | The AI assistant calls validated tools and never writes SQL | Accepted |
| [0008](0008-plain-sql-and-python-over-a-framework.md) | Plain SQL and Python for transformations | Accepted |
| [0009](0009-api-reads-snowflake-directly.md) | The API reads Snowflake directly | Accepted |
