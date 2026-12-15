-- {{gold}}.CURRENT_ROSTERS: latest MLB Stats API roster per team, flattened from JSON
-- and linked to the club's player record through the MLBAM id.  Players not yet in the
-- legacy database (for example, recent call-ups) are kept with HAS_LEGACY_RECORD = FALSE
-- so the gap is visible rather than dropped.
--
-- Identities and franchises are resolved through tables of the same release ({{gold}}),
-- never through SILVER: a roster-only release clones the live release and runs this file
-- alone, and SILVER may by then hold a newer build that failed its gates.  Rosters therefore
-- always reference players in the DIM_PLAYER they are published with.

CREATE OR REPLACE TABLE {{gold}}.CURRENT_ROSTERS AS
WITH latest AS (
    -- Exactly the snapshots recorded in this release's inputs (one per club and roster type),
    -- not "the newest in BRONZE", so the release can say which date each club's roster is from.
    SELECT r.TEAM_ID, r.ROSTER_TYPE, r.ROSTER_DATE, r.PAYLOAD
    FROM BRONZE.MLB_ROSTER_RAW AS r
    JOIN {{gold}}.RELEASE_INPUTS AS i
      ON i.SOURCE = 'MLB_ROSTERS' AND i.STATUS = 'RECEIVED'
     AND i.TEAM_ID = r.TEAM_ID AND i.ROSTER_TYPE = r.ROSTER_TYPE
     AND i.SOURCE_EFFECTIVE_DATE = r.ROSTER_DATE AND i.SOURCE_BATCH_ID = r._BATCH_ID
    QUALIFY ROW_NUMBER() OVER (PARTITION BY r.TEAM_ID, r.ROSTER_TYPE ORDER BY r._LOADED_AT DESC) = 1
),
club_team AS (   -- the club's own team code for each franchise, from its latest season
    SELECT FRANCHISE_ID, TEAM_ID
    FROM {{gold}}.TEAM_SEASON_SUMMARY
    QUALIFY ROW_NUMBER() OVER (PARTITION BY FRANCHISE_ID ORDER BY SEASON DESC) = 1
)
SELECT
    l.TEAM_ID                                   AS MLB_TEAM_ID,
    f.FRANCHISE_ID,
    ct.TEAM_ID,
    l.ROSTER_TYPE,
    l.ROSTER_DATE,
    r.value:person:id::INTEGER                  AS MLBAM_ID,
    r.value:person:fullName::STRING             AS PLAYER_NAME,
    r.value:jerseyNumber::STRING                AS JERSEY_NUMBER,
    r.value:position:abbreviation::STRING       AS POSITION,
    r.value:status:description::STRING          AS STATUS,
    d.PLAYER_ID,
    d.PLAYER_ID IS NOT NULL                     AS HAS_LEGACY_RECORD
FROM latest AS l,
     LATERAL FLATTEN(input => l.PAYLOAD:roster) AS r
LEFT JOIN {{gold}}.FRANCHISES AS f  ON f.MLB_TEAM_ID = l.TEAM_ID
LEFT JOIN club_team AS ct           ON ct.FRANCHISE_ID = f.FRANCHISE_ID
LEFT JOIN {{gold}}.DIM_PLAYER AS d  ON d.MLBAM_ID = r.value:person:id::INTEGER;

-- Current roster membership on the player record: cleared, then set from today's rosters
-- (one row per player: the most recent roster date, the 40-man roster first).
UPDATE {{gold}}.DIM_PLAYER
SET CURRENT_TEAM_ID = NULL, CURRENT_FRANCHISE_ID = NULL, CURRENT_MLB_TEAM_ID = NULL, ROSTER_AS_OF_DATE = NULL
WHERE ROSTER_AS_OF_DATE IS NOT NULL;

UPDATE {{gold}}.DIM_PLAYER AS d
SET CURRENT_TEAM_ID = c.TEAM_ID,
    CURRENT_FRANCHISE_ID = c.FRANCHISE_ID,
    CURRENT_MLB_TEAM_ID = c.MLB_TEAM_ID,
    ROSTER_AS_OF_DATE = c.ROSTER_DATE
FROM (
    SELECT PLAYER_ID, TEAM_ID, FRANCHISE_ID, MLB_TEAM_ID, ROSTER_DATE
    FROM {{gold}}.CURRENT_ROSTERS
    WHERE PLAYER_ID IS NOT NULL
    QUALIFY ROW_NUMBER() OVER (PARTITION BY PLAYER_ID
                               ORDER BY ROSTER_DATE DESC, IFF(ROSTER_TYPE = '40Man', 0, 1), MLB_TEAM_ID) = 1
) AS c
WHERE d.PLAYER_ID = c.PLAYER_ID;
