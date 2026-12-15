-- SILVER.REGISTER and SILVER.PLAYER_ID_XREF
-- Reconcile player identifiers across providers: the club's legacy id (Lahman
-- playerID), MLBAM (MLB Stats API / Statcast), FanGraphs, Baseball-Reference,
-- and Retrosheet.  The vendor register is matched on Baseball-Reference id
-- first, then Retrosheet id; disagreements are flagged, never silently resolved.

CREATE OR REPLACE TABLE SILVER.REGISTER AS
SELECT
    KEY_PERSON                               AS REGISTER_PERSON_ID,
    KEY_UUID                                 AS REGISTER_UUID,
    TRY_CAST(KEY_MLBAM AS INTEGER)           AS MLBAM_ID,
    NULLIF(TRIM(KEY_RETRO), '')              AS RETRO_ID,
    NULLIF(TRIM(KEY_BBREF), '')              AS BBREF_ID,
    TRY_CAST(KEY_FANGRAPHS AS INTEGER)       AS FANGRAPHS_ID,
    NAME_FIRST,
    NAME_LAST,
    TRY_CAST(BIRTH_YEAR AS INTEGER)          AS BIRTH_YEAR,
    TRY_CAST(MLB_PLAYED_FIRST AS INTEGER)    AS MLB_PLAYED_FIRST,
    TRY_CAST(MLB_PLAYED_LAST AS INTEGER)     AS MLB_PLAYED_LAST,
    _FEED_DATE                               AS FEED_DATE
FROM BRONZE.CHADWICK_PEOPLE
-- The vendor file this release uses, named in its recorded inputs (bbdp/release_inputs.py):
-- normally the newest accepted file; for a restoration, the file the original release used.
WHERE _FEED_DATE = '{{vendor_feed_date}}' AND _BATCH_ID = '{{vendor_batch_id}}'
-- A person delivered twice with different values is reported by the data quality check
-- vendor_register_conflicting_records (ERROR); exact repeats collapse to one row here.
QUALIFY ROW_NUMBER() OVER (PARTITION BY KEY_PERSON ORDER BY _SOURCE_ROW DESC) = 1;

CREATE OR REPLACE TABLE SILVER.PLAYER_ID_XREF AS
WITH by_bbref AS (
    -- A match is used only when it is one-to-one in both directions.  Some legacy
    -- rows carry another player's Baseball-Reference or Retrosheet id; those
    -- ambiguous matches go to SILVER.PLAYER_ID_EXCEPTIONS instead.
    SELECT p.PLAYER_ID, r.*
    FROM SILVER.PEOPLE AS p
    JOIN SILVER.REGISTER AS r ON r.BBREF_ID = p.BBREF_ID
    QUALIFY COUNT(*) OVER (PARTITION BY p.PLAYER_ID) = 1
        AND COUNT(*) OVER (PARTITION BY r.REGISTER_PERSON_ID) = 1
),
by_retro AS (
    SELECT p.PLAYER_ID, r.*
    FROM SILVER.PEOPLE AS p
    JOIN SILVER.REGISTER AS r ON r.RETRO_ID = p.RETRO_ID
    QUALIFY COUNT(*) OVER (PARTITION BY p.PLAYER_ID) = 1
        AND COUNT(*) OVER (PARTITION BY r.REGISTER_PERSON_ID) = 1
),
shared_source_ids AS (
    SELECT PLAYER_ID FROM SILVER.PEOPLE
    WHERE BBREF_ID IN (SELECT BBREF_ID FROM SILVER.PEOPLE WHERE BBREF_ID IS NOT NULL
                       GROUP BY BBREF_ID HAVING COUNT(*) > 1)
       OR RETRO_ID IN (SELECT RETRO_ID FROM SILVER.PEOPLE WHERE RETRO_ID IS NOT NULL
                       GROUP BY RETRO_ID HAVING COUNT(*) > 1)
),
matched AS (
    SELECT
        p.PLAYER_ID,
        p.NAME_FIRST,
        p.NAME_LAST,
        p.BIRTH_YEAR,
        p.BBREF_ID,
        p.RETRO_ID,
        b.REGISTER_PERSON_ID AS BBREF_PERSON,
        rt.REGISTER_PERSON_ID AS RETRO_PERSON,
        COALESCE(b.MLBAM_ID, rt.MLBAM_ID)               AS MLBAM_ID,
        COALESCE(b.FANGRAPHS_ID, rt.FANGRAPHS_ID)       AS FANGRAPHS_ID,
        COALESCE(b.REGISTER_UUID, rt.REGISTER_UUID)     AS REGISTER_UUID,
        COALESCE(b.BIRTH_YEAR, rt.BIRTH_YEAR)           AS REGISTER_BIRTH_YEAR,
        COALESCE(b.FEED_DATE, rt.FEED_DATE)             AS REGISTER_FEED_DATE,
        s.PLAYER_ID IS NOT NULL                         AS HAS_SHARED_SOURCE_ID
    FROM SILVER.PEOPLE AS p
    LEFT JOIN by_bbref AS b  ON b.PLAYER_ID = p.PLAYER_ID
    LEFT JOIN by_retro AS rt ON rt.PLAYER_ID = p.PLAYER_ID
    LEFT JOIN shared_source_ids AS s ON s.PLAYER_ID = p.PLAYER_ID
),
classified AS (
    SELECT m.*,
        CASE
            WHEN BBREF_PERSON IS NOT NULL AND RETRO_PERSON IS NOT NULL AND BBREF_PERSON <> RETRO_PERSON THEN 'CONFLICT'
            WHEN HAS_SHARED_SOURCE_ID THEN 'AMBIGUOUS'
            WHEN BBREF_PERSON IS NOT NULL AND RETRO_PERSON IS NOT NULL THEN 'BBREF_AND_RETRO'
            WHEN BBREF_PERSON IS NOT NULL THEN 'BBREF'
            WHEN RETRO_PERSON IS NOT NULL THEN 'RETRO'
            ELSE 'UNMATCHED'
        END AS MATCH_METHOD
    FROM matched AS m
)
SELECT
    PLAYER_ID,
    NAME_FIRST,
    NAME_LAST,
    -- Conflicting or ambiguous matches never publish a vendor id.
    CASE WHEN MATCH_METHOD IN ('CONFLICT', 'AMBIGUOUS') THEN NULL ELSE MLBAM_ID END     AS MLBAM_ID,
    CASE WHEN MATCH_METHOD IN ('CONFLICT', 'AMBIGUOUS') THEN NULL ELSE FANGRAPHS_ID END AS FANGRAPHS_ID,
    BBREF_ID,
    RETRO_ID,
    CASE WHEN MATCH_METHOD IN ('CONFLICT', 'AMBIGUOUS') THEN NULL ELSE REGISTER_UUID END AS REGISTER_UUID,
    MATCH_METHOD,
    -- Birth-year agreement is a cheap sanity check on every match.
    CASE
        WHEN REGISTER_BIRTH_YEAR IS NULL OR BIRTH_YEAR IS NULL THEN NULL
        ELSE ABS(REGISTER_BIRTH_YEAR - BIRTH_YEAR) <= 1
    END                                                                               AS BIRTH_YEAR_AGREES,
    REGISTER_FEED_DATE
FROM classified;

-- Exceptions for data stewards: every record whose identifiers need a human look.
CREATE OR REPLACE TABLE SILVER.PLAYER_ID_EXCEPTIONS AS
SELECT
    x.PLAYER_ID,
    x.NAME_FIRST,
    x.NAME_LAST,
    x.BBREF_ID,
    x.RETRO_ID,
    CASE
        WHEN x.MATCH_METHOD = 'CONFLICT'  THEN 'Baseball-Reference and Retrosheet ids match different vendor records'
        WHEN x.MATCH_METHOD = 'AMBIGUOUS' THEN 'Legacy record shares a Baseball-Reference or Retrosheet id with another player'
        WHEN x.BIRTH_YEAR_AGREES = FALSE  THEN 'Vendor birth year differs from the legacy record by more than one year'
        WHEN x.MATCH_METHOD = 'UNMATCHED' AND p.FINAL_GAME_DATE >= '2015-01-01'
                                          THEN 'Recent player with no vendor match (no MLBAM id for Statcast joins)'
    END AS EXCEPTION_REASON,
    x.REGISTER_FEED_DATE
FROM SILVER.PLAYER_ID_XREF AS x
JOIN SILVER.PEOPLE AS p ON p.PLAYER_ID = x.PLAYER_ID
WHERE x.MATCH_METHOD IN ('CONFLICT', 'AMBIGUOUS')
   OR x.BIRTH_YEAR_AGREES = FALSE
   OR (x.MATCH_METHOD = 'UNMATCHED' AND p.FINAL_GAME_DATE >= '2015-01-01');
