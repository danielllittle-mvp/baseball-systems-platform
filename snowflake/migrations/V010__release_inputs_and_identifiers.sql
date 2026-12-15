-- V010: separate identifiers, and record the exact inputs of every release.
--
-- A release id names one publication and is never reused.  The source extraction it was
-- built from (SOURCE_BATCH_ID), the build execution (TRANSFORMATION_RUN_ID) and, for a
-- restoration, the release whose recorded inputs it rebuilt (RESTORED_FROM_RELEASE_ID) are
-- recorded separately, so restoring a past release publishes a new release with the
-- original source lineage (data architecture review DATA-001).

ALTER TABLE OPS.RELEASE_HISTORY ADD COLUMN TRANSFORMATION_RUN_ID VARCHAR(40);       -- OPS.PIPELINE_RUNS.RUN_ID
ALTER TABLE OPS.RELEASE_HISTORY ADD COLUMN RESTORED_FROM_RELEASE_ID VARCHAR(20);

-- The exact inputs of each release: the legacy batch, the vendor register file, the roster
-- snapshot of every expected club (or MISSING), and the franchise mapping version.  Each
-- release also publishes these rows as GOLD.RELEASE_INPUTS; this copy outlives the schema
-- swaps, so a past release can be rebuilt from the same inputs (restore-release).
CREATE TABLE IF NOT EXISTS OPS.RELEASE_INPUTS (
  RELEASE_ID            VARCHAR(20)   NOT NULL,
  SOURCE                VARCHAR(40)   NOT NULL,
  INPUT_KEY             VARCHAR(100)  NOT NULL,
  TEAM_ID               INTEGER,
  ROSTER_TYPE           VARCHAR(20),
  SOURCE_BATCH_ID       VARCHAR(40),
  SOURCE_EFFECTIVE_DATE DATE,
  SOURCE_LOADED_AT      TIMESTAMP_NTZ,
  EXPECTED              BOOLEAN       NOT NULL,
  STATUS                VARCHAR(20)   NOT NULL,
  CONSTRAINT PK_RELEASE_INPUTS PRIMARY KEY (RELEASE_ID, SOURCE, INPUT_KEY)
) COMMENT = 'Exact inputs of every GOLD release; used to restore a past release';

GRANT DELETE ON TABLE OPS.RELEASE_INPUTS TO ROLE BASEBALL_TRANSFORMER;
