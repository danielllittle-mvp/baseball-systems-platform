# 0005. Transformation SQL is tested on Snowflake

## Context
Silver and gold SQL needs automated tests.  A different local engine would be cheaper, but it would test a translated dialect rather than the SQL that runs in production, and differences between engines would surface only after deployment.

## Decision
Test the SQL where it runs.  `tests/test_transforms_snowflake.py` creates a transient, uniquely named Snowflake database, applies the versioned migrations, loads real 2022 to 2025 fixture data through the production `PUT`/`COPY` code, runs every silver and gold SQL file and every data quality check, asserts known results, and drops the database.  CI runs it on pushes to the main branch and on demand, with a dedicated key-pair user stored in repository secrets.  Unit tests for migrations, reconciliation, the vendor feed, and the data quality framework run on every pull request without Snowflake, and the API tests replay recorded query results ([decision 0009](0009-api-reads-snowflake-directly.md)).

## Consequences
* The tested SQL is exactly the production SQL; there is no translation layer to maintain.
* Each run uses a few minutes of an X-Small warehouse, covered by the resource monitor.
* Pull requests from forks cannot use the secrets, so their SQL is tested after merge or by a maintainer on demand.
* The engineer role needs `CREATE DATABASE` on the account to create the transient test database.
