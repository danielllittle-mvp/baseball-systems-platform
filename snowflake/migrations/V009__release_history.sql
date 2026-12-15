-- V009: an independent history of GOLD releases.
--
-- GOLD.RELEASE says which release a schema holds, but it moves with the schema in every
-- swap, so it cannot say whether a release was ever published successfully.  This table
-- lives outside both GOLD schemas and records each release's outcome.  bbdp/transform.py
-- writes it at every publish and rollback, and rollback is allowed only to the release
-- recorded as live immediately before the current one (status SUPERSEDED).
--
-- STATUS: PREPARED (candidate complete, swap not yet attempted or outcome not yet known),
-- PUBLISHED (live now), SUPERSEDED (was live, replaced by a later release), FAILED (never
-- published), ROLLED_BACK (was live, withdrawn by a rollback).

CREATE TABLE IF NOT EXISTS OPS.RELEASE_HISTORY (
  RELEASE_ID          VARCHAR(20)   NOT NULL,
  PREVIOUS_RELEASE_ID VARCHAR(20),               -- the release live when this one was prepared
  KIND                VARCHAR(20)   NOT NULL,    -- FULL, ROSTERS, UNKNOWN (published before this table existed)
  STATUS              VARCHAR(20)   NOT NULL,
  SOURCE_BATCH_ID     VARCHAR(20),               -- legacy batch (FULL) or roster batch (ROSTERS)
  VALIDATION_STATUS   VARCHAR(400),              -- the gates the candidate passed
  PREPARED_AT         TIMESTAMP_NTZ NOT NULL,
  PUBLISHED_AT        TIMESTAMP_NTZ,             -- first successful publication
  UPDATED_AT          TIMESTAMP_NTZ NOT NULL,
  DETAIL              VARCHAR(4000),
  CONSTRAINT PK_RELEASE_HISTORY PRIMARY KEY (RELEASE_ID)
) COMMENT = 'Outcome of every GOLD release; the authority for rollback';

-- The transformer already has SELECT and INSERT on OPS tables (V004); outcomes are updated
-- in place, and a failed attempt is replaced when its release id is retried.
GRANT UPDATE, DELETE ON TABLE OPS.RELEASE_HISTORY TO ROLE BASEBALL_TRANSFORMER;
