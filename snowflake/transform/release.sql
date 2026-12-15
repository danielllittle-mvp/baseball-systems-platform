-- Completes a candidate release in {{gold}} (GOLD_STAGING) just before it is published.
-- RELEASE is written last: its presence marks the candidate as complete, and only a
-- schema holding a RELEASE row can be published or rolled back to.

-- One row per table in the release, for the application's data health page.
CREATE OR REPLACE TABLE {{gold}}.DATA_FRESHNESS AS
SELECT
    'GOLD.' || TABLE_NAME                  AS TABLE_NAME,
    ROW_COUNT,
    LAST_ALTERED::TIMESTAMP_NTZ            AS LAST_REFRESHED_AT,
    '{{batch_id}}'                         AS SOURCE_BATCH_ID
FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_SCHEMA = '{{gold}}'
  AND TABLE_TYPE = 'BASE TABLE'
  AND TABLE_NAME NOT IN ('DATA_FRESHNESS', 'RELEASE');

CREATE OR REPLACE TABLE {{gold}}.RELEASE AS
SELECT
    '{{batch_id}}'                         AS RELEASE_ID,
    CURRENT_TIMESTAMP()::TIMESTAMP_NTZ     AS PREPARED_AT,
    COUNT(*)                               AS TABLE_COUNT,
    SUM(ROW_COUNT)                         AS TOTAL_ROWS
FROM {{gold}}.DATA_FRESHNESS;
