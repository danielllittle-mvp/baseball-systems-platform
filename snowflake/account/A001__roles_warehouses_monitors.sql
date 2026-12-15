-- Account-level objects: roles, warehouses, resource monitor, database.
-- Run as ACCOUNTADMIN with:  python -m bbdp.migrate account
-- Idempotent: safe to re-run.  Every change is reviewed in Git and applied by script.

-- ---------------------------------------------------------------------------
-- Role hierarchy (functional roles; least privilege)
--   BASEBALL_APP_READER   read GOLD and OPS, except scouting (the Node.js API's general role)
--   BASEBALL_SCOUTING_READER read scouting data (SCOUTING schema, GOLD.SCOUTING_LATEST);
--                         granted separately, not inherited by analysts
--   BASEBALL_ANALYST      read SILVER and GOLD, except scouting (Baseball R&D, analysts)
--   BASEBALL_LOADER       write BRONZE and OPS (ingestion jobs)
--   BASEBALL_TRANSFORMER  read BRONZE, write SILVER, GOLD, OPS (transformation jobs)
--   BASEBALL_ENGINEER     owns the database; inherits all of the above
-- ---------------------------------------------------------------------------
USE ROLE SECURITYADMIN;
CREATE ROLE IF NOT EXISTS BASEBALL_APP_READER COMMENT = 'Read-only access to GOLD and OPS for applications';
CREATE ROLE IF NOT EXISTS BASEBALL_SCOUTING_READER COMMENT = 'Read access to scouting data only; granted per user or service';
CREATE ROLE IF NOT EXISTS BASEBALL_ANALYST COMMENT = 'Read access to SILVER and GOLD (except scouting) for analysts and R&D';
CREATE ROLE IF NOT EXISTS BASEBALL_LOADER COMMENT = 'Ingestion jobs: write BRONZE and OPS';
CREATE ROLE IF NOT EXISTS BASEBALL_TRANSFORMER COMMENT = 'Transformation jobs: read BRONZE, write SILVER, GOLD, OPS';
CREATE ROLE IF NOT EXISTS BASEBALL_ENGINEER COMMENT = 'Data engineering: owns the baseball database';

GRANT ROLE BASEBALL_APP_READER TO ROLE BASEBALL_ANALYST;
GRANT ROLE BASEBALL_ANALYST TO ROLE BASEBALL_ENGINEER;
GRANT ROLE BASEBALL_LOADER TO ROLE BASEBALL_ENGINEER;
GRANT ROLE BASEBALL_TRANSFORMER TO ROLE BASEBALL_ENGINEER;
GRANT ROLE BASEBALL_SCOUTING_READER TO ROLE BASEBALL_ENGINEER;
GRANT ROLE BASEBALL_ENGINEER TO ROLE SYSADMIN;

-- ---------------------------------------------------------------------------
-- Warehouses: sized per workload, X-Small to start, auto-suspend after 60s idle.
-- Separate warehouses keep app queries from queuing behind loads, and make
-- credit use attributable by workload in WAREHOUSE_METERING_HISTORY.
-- ---------------------------------------------------------------------------
USE ROLE SYSADMIN;
CREATE WAREHOUSE IF NOT EXISTS BASEBALL_LOAD_WH
  WAREHOUSE_SIZE = 'XSMALL' AUTO_SUSPEND = 60 AUTO_RESUME = TRUE INITIALLY_SUSPENDED = TRUE
  STATEMENT_TIMEOUT_IN_SECONDS = 1800
  COMMENT = 'Ingestion: PUT/COPY into BRONZE';
CREATE WAREHOUSE IF NOT EXISTS BASEBALL_TRANSFORM_WH
  WAREHOUSE_SIZE = 'XSMALL' AUTO_SUSPEND = 60 AUTO_RESUME = TRUE INITIALLY_SUSPENDED = TRUE
  STATEMENT_TIMEOUT_IN_SECONDS = 1800
  COMMENT = 'Transformations, data quality checks, reconciliation';
CREATE WAREHOUSE IF NOT EXISTS BASEBALL_APP_WH
  WAREHOUSE_SIZE = 'XSMALL' AUTO_SUSPEND = 60 AUTO_RESUME = TRUE INITIALLY_SUSPENDED = TRUE
  STATEMENT_TIMEOUT_IN_SECONDS = 120
  COMMENT = 'Interactive application and analyst queries';

GRANT USAGE ON WAREHOUSE BASEBALL_LOAD_WH TO ROLE BASEBALL_LOADER;
GRANT USAGE ON WAREHOUSE BASEBALL_TRANSFORM_WH TO ROLE BASEBALL_TRANSFORMER;
GRANT USAGE ON WAREHOUSE BASEBALL_APP_WH TO ROLE BASEBALL_APP_READER;
GRANT OPERATE, MONITOR ON WAREHOUSE BASEBALL_LOAD_WH TO ROLE BASEBALL_ENGINEER;
GRANT OPERATE, MONITOR ON WAREHOUSE BASEBALL_TRANSFORM_WH TO ROLE BASEBALL_ENGINEER;
GRANT OPERATE, MONITOR ON WAREHOUSE BASEBALL_APP_WH TO ROLE BASEBALL_ENGINEER;

-- ---------------------------------------------------------------------------
-- Cost control: a monthly credit quota across the platform's warehouses.
-- Notify at 75%, suspend after running queries finish at 100%, suspend
-- immediately at 110%.  Adjust CREDIT_QUOTA to the trial or contract budget.
-- ---------------------------------------------------------------------------
USE ROLE ACCOUNTADMIN;
CREATE RESOURCE MONITOR IF NOT EXISTS BASEBALL_MONTHLY_RM
  WITH CREDIT_QUOTA = 20 FREQUENCY = MONTHLY START_TIMESTAMP = IMMEDIATELY
  TRIGGERS ON 75 PERCENT DO NOTIFY
           ON 100 PERCENT DO SUSPEND
           ON 110 PERCENT DO SUSPEND_IMMEDIATE;
ALTER WAREHOUSE BASEBALL_LOAD_WH SET RESOURCE_MONITOR = BASEBALL_MONTHLY_RM;
ALTER WAREHOUSE BASEBALL_TRANSFORM_WH SET RESOURCE_MONITOR = BASEBALL_MONTHLY_RM;
ALTER WAREHOUSE BASEBALL_APP_WH SET RESOURCE_MONITOR = BASEBALL_MONTHLY_RM;

-- Engineers can review credit and query history (SNOWFLAKE.ACCOUNT_USAGE views).
GRANT IMPORTED PRIVILEGES ON DATABASE SNOWFLAKE TO ROLE BASEBALL_ENGINEER;
-- CI creates a transient, uniquely named test database per run and drops it afterward.
GRANT CREATE DATABASE ON ACCOUNT TO ROLE BASEBALL_ENGINEER;

-- ---------------------------------------------------------------------------
-- Database, owned by the engineering role.  Schemas and tables are created by
-- the versioned migrations in snowflake/migrations.
-- ---------------------------------------------------------------------------
USE ROLE SYSADMIN;
CREATE DATABASE IF NOT EXISTS {{database}} DATA_RETENTION_TIME_IN_DAYS = 1
  COMMENT = 'Baseball systems platform (bronze, silver, gold)';
GRANT OWNERSHIP ON DATABASE {{database}} TO ROLE BASEBALL_ENGINEER COPY CURRENT GRANTS;
GRANT USAGE ON DATABASE {{database}} TO ROLE BASEBALL_APP_READER;
GRANT USAGE ON DATABASE {{database}} TO ROLE BASEBALL_LOADER;
GRANT USAGE ON DATABASE {{database}} TO ROLE BASEBALL_TRANSFORMER;

-- The person running the platform gets the engineering role.
USE ROLE SECURITYADMIN;
GRANT ROLE BASEBALL_ENGINEER TO USER {{engineer_user}};
