-- V005: GOLD_STAGING schema for blue/green publishing.
-- GOLD tables are built here first, validated by data quality checks, and only
-- then published to GOLD with zero-copy clones.  If a check fails, consumers keep
-- reading the last good GOLD tables.

CREATE SCHEMA IF NOT EXISTS GOLD_STAGING WITH MANAGED ACCESS
  COMMENT = 'Candidate GOLD tables awaiting data quality approval';

GRANT USAGE, CREATE TABLE, CREATE VIEW ON SCHEMA GOLD_STAGING TO ROLE BASEBALL_TRANSFORMER;
