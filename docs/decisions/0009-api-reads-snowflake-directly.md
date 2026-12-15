# 0009. The API reads Snowflake directly

## Context
The platform consolidates baseball data on Snowflake, with SQL Server retired report by report.  The front office application makes many small queries during the day.  Two designs were considered for serving them:

1. Copy published gold tables into a separate application database (for example PostgreSQL) after each publish, and have the API read that copy.
2. Have the API read Snowflake gold directly.

The copy reduces Snowflake compute for interactive traffic and isolates the application from warehouse availability.  It also adds a third database to operate, back up, and secure, a copy job that can fail, and a second definition of every served table that must track gold, for a team whose stated direction is consolidating on Snowflake.

## Decision
The API reads Snowflake gold directly, through a key-pair service user with the read-only `BASEBALL_APP_READER` role on a dedicated X-Small warehouse (`BASEBALL_APP_WH`) with 60-second auto-suspend and a two-minute statement timeout.  Repeated reads are absorbed by the API's cache for slow-changing queries, which is cleared within a minute of a new GOLD release, and by Snowflake's result cache.

## Consequences
* One system of record for every consumer: reports, models, analysts, and the application see the same published tables.
* Interactive use consumes app-warehouse credits.  They are attributed separately (`snowflake/ops/cost_monitoring.sql`) and capped by the resource monitor; if usage grows to the point that a copy is cheaper, option 1 can be added without changing the API's repository code.
* The application depends on Snowflake availability.
* API tests cannot use a local database.  They replay recorded query results on every pull request and run live against Snowflake in the Snowflake CI job.
