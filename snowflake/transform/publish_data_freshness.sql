-- GOLD.DATA_FRESHNESS: one row per published table, for the app's health page.
-- Built last so its timestamps reflect the completed publish.

CREATE OR REPLACE TABLE GOLD.DATA_FRESHNESS AS
SELECT
    'GOLD.' || TABLE_NAME                  AS TABLE_NAME,
    ROW_COUNT,
    LAST_ALTERED::TIMESTAMP_NTZ            AS LAST_REFRESHED_AT,
    '{{batch_id}}'                         AS SOURCE_BATCH_ID
FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_SCHEMA = 'GOLD' AND TABLE_NAME <> 'DATA_FRESHNESS';
