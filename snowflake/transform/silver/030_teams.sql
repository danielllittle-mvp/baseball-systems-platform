-- SILVER.TEAM_SEASONS: one row per team per season, conformed to a stable franchise.
-- Team identifiers change over time (relocations and rebrandings issue a new team
-- id), so every consumer joins on FRANCHISE_ID for history and TEAM_ID for a season.

CREATE OR REPLACE TABLE SILVER.FRANCHISES AS
SELECT
    TRIM(FRANCHID)              AS FRANCHISE_ID,
    TRIM(FRANCHNAME)            AS FRANCHISE_NAME,
    UPPER(ACTIVE) = 'Y'         AS IS_ACTIVE
FROM BRONZE.LAHMAN_TEAMS_FRANCHISES
WHERE _BATCH_ID = '{{batch_id}}'
QUALIFY ROW_NUMBER() OVER (PARTITION BY TRIM(FRANCHID) ORDER BY _SOURCE_ROW DESC) = 1;

CREATE OR REPLACE TABLE SILVER.TEAM_SEASONS AS
SELECT
    TRY_CAST(YEARID AS INTEGER)            AS SEASON,
    TRIM(TEAMID)                           AS TEAM_ID,
    TRIM(FRANCHID)                         AS FRANCHISE_ID,
    TRIM(LGID)                             AS LEAGUE_ID,
    NULLIF(TRIM(DIVID), '')                AS DIVISION_ID,
    TRIM(NAME)                             AS TEAM_NAME,
    TRIM(PARK)                             AS PARK_NAME,
    TRY_CAST(RANK AS INTEGER)              AS DIVISION_RANK,
    COALESCE(TRY_CAST(G AS INTEGER), 0)    AS G,
    COALESCE(TRY_CAST(W AS INTEGER), 0)    AS W,
    COALESCE(TRY_CAST(L AS INTEGER), 0)    AS L,
    COALESCE(TRY_CAST(R AS INTEGER), 0)    AS R,
    COALESCE(TRY_CAST(RA AS INTEGER), 0)   AS RA,
    COALESCE(TRY_CAST(HR AS INTEGER), 0)   AS HR,
    TRY_CAST(ERA AS DECIMAL(6,2))          AS ERA,
    TRY_CAST(ATTENDANCE AS INTEGER)        AS ATTENDANCE,
    UPPER(DIVWIN) = 'Y'                    AS WON_DIVISION,
    UPPER(WCWIN) = 'Y'                     AS WON_WILD_CARD,
    UPPER(LGWIN) = 'Y'                     AS WON_PENNANT,
    UPPER(WSWIN) = 'Y'                     AS WON_WORLD_SERIES,
    TRIM(TEAMIDBR)                         AS TEAM_ID_BBREF,
    TRIM(TEAMIDRETRO)                      AS TEAM_ID_RETRO
FROM BRONZE.LAHMAN_TEAMS
WHERE _BATCH_ID = '{{batch_id}}'
QUALIFY ROW_NUMBER() OVER (PARTITION BY YEARID, TEAMID ORDER BY _SOURCE_ROW DESC) = 1;

-- MLB Stats API team ids for active franchises (reference data, versioned in Git).
CREATE OR REPLACE TABLE SILVER.FRANCHISE_MLB_TEAM AS
SELECT FRANCHISE_ID, MLB_TEAM_ID, CLUB_ABBREV
FROM (VALUES
    ('ANA', 108, 'LAA'), ('ARI', 109, 'AZ'),  ('BAL', 110, 'BAL'), ('BOS', 111, 'BOS'),
    ('CHC', 112, 'CHC'), ('CIN', 113, 'CIN'), ('CLE', 114, 'CLE'), ('COL', 115, 'COL'),
    ('DET', 116, 'DET'), ('HOU', 117, 'HOU'), ('KCR', 118, 'KC'),  ('LAD', 119, 'LAD'),
    ('WSN', 120, 'WSH'), ('NYM', 121, 'NYM'), ('OAK', 133, 'ATH'), ('PIT', 134, 'PIT'),
    ('SDP', 135, 'SD'),  ('SEA', 136, 'SEA'), ('SFG', 137, 'SF'),  ('STL', 138, 'STL'),
    ('TBD', 139, 'TB'),  ('TEX', 140, 'TEX'), ('TOR', 141, 'TOR'), ('MIN', 142, 'MIN'),
    ('PHI', 143, 'PHI'), ('ATL', 144, 'ATL'), ('CHW', 145, 'CWS'), ('FLA', 146, 'MIA'),
    ('NYY', 147, 'NYY'), ('MIL', 158, 'MIL')
) AS v (FRANCHISE_ID, MLB_TEAM_ID, CLUB_ABBREV);
