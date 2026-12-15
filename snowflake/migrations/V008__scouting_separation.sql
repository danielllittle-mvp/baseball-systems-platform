-- V008: separate scouting data from general research and application access.
--
-- Scouting reports move out of SILVER (readable by every analyst) into a SCOUTING schema
-- readable only by BASEBALL_SCOUTING_READER, which is granted per user or service and is
-- not inherited by BASEBALL_ANALYST or BASEBALL_APP_READER.  In GOLD, the publish step
-- grants SCOUTING_LATEST to BASEBALL_SCOUTING_READER only (bbdp/transform.py), so the
-- API's general connection cannot read scouting data even if application code asks.
-- Requires the role from snowflake/account (re-run: python -m bbdp.migrate account).

CREATE SCHEMA IF NOT EXISTS SCOUTING WITH MANAGED ACCESS
  COMMENT = 'Scouting reports (synthetic in this project); BASEBALL_SCOUTING_READER only';

GRANT USAGE, CREATE TABLE ON SCHEMA SCOUTING TO ROLE BASEBALL_TRANSFORMER;
GRANT USAGE ON SCHEMA SCOUTING TO ROLE BASEBALL_SCOUTING_READER;
GRANT SELECT ON ALL TABLES IN SCHEMA SCOUTING TO ROLE BASEBALL_SCOUTING_READER;
GRANT SELECT ON FUTURE TABLES IN SCHEMA SCOUTING TO ROLE BASEBALL_SCOUTING_READER;

-- Table grants in GOLD are made per table at publish; readers need schema usage on both
-- schemas that take turns being GOLD.
GRANT USAGE ON SCHEMA GOLD TO ROLE BASEBALL_SCOUTING_READER;
GRANT USAGE ON SCHEMA GOLD_STAGING TO ROLE BASEBALL_SCOUTING_READER;

-- The copy in SILVER is no longer built; remove it so analysts cannot read stale scouting data.
DROP TABLE IF EXISTS SILVER.SCOUTING_REPORTS;
