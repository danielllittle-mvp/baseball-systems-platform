-- Query tuning workflow.  Find the slowest statements, then check pruning, spilling, and queuing.

-- 1. Slowest statements in the last 7 days with the signals that explain them.
SELECT QUERY_ID, WAREHOUSE_NAME, WAREHOUSE_SIZE, LEFT(QUERY_TEXT, 120) AS QUERY,
       TOTAL_ELAPSED_TIME / 1000                                    AS SECONDS,
       PARTITIONS_SCANNED, PARTITIONS_TOTAL,
       ROUND(PARTITIONS_SCANNED / NULLIF(PARTITIONS_TOTAL, 0), 2)   AS SCAN_RATIO,          -- near 1.0 = no pruning
       BYTES_SPILLED_TO_LOCAL_STORAGE, BYTES_SPILLED_TO_REMOTE_STORAGE,                   -- spilling = warehouse too small
       QUEUED_OVERLOAD_TIME / 1000                                  AS QUEUED_SECONDS        -- queuing = contention
FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
WHERE WAREHOUSE_NAME LIKE 'BASEBALL_%' AND START_TIME >= DATEADD('day', -7, CURRENT_TIMESTAMP())
  AND EXECUTION_STATUS = 'SUCCESS'
ORDER BY TOTAL_ELAPSED_TIME DESC
LIMIT 25;

-- 2. The API filters season tables by SEASON.  If those tables grow (for example,
--    pitch-level data), check how well they are clustered on it before adding a key.
SELECT SYSTEM$CLUSTERING_INFORMATION('GOLD.PLAYER_SEASON_BATTING', '(SEASON)');
-- ALTER TABLE GOLD.PLAYER_SEASON_BATTING CLUSTER BY (SEASON);   -- only if pruning is poor and the table is large

-- 3. Repeated identical app queries should hit the result cache (no warehouse time).
SELECT COUNT_IF(BYTES_SCANNED = 0 AND COMPILATION_TIME > 0) AS LIKELY_RESULT_CACHE_HITS, COUNT(*) AS TOTAL
FROM SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY
WHERE WAREHOUSE_NAME = 'BASEBALL_APP_WH' AND START_TIME >= DATEADD('day', -1, CURRENT_TIMESTAMP());

-- 4. Inspect one query's operator profile.
-- SELECT * FROM TABLE(GET_QUERY_OPERATOR_STATS('<query_id>'));
