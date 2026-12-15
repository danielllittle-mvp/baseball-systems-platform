-- {{gold}}.CURRENT_ROSTERS: latest MLB Stats API roster per team, flattened from JSON
-- and linked to the club's player record through the MLBAM id cross-reference.
-- Players not yet in the legacy database (for example, recent call-ups) are kept
-- with HAS_LEGACY_RECORD = FALSE so the gap is visible rather than dropped.

CREATE OR REPLACE TABLE {{gold}}.CURRENT_ROSTERS AS
WITH latest AS (
    SELECT TEAM_ID, ROSTER_TYPE, ROSTER_DATE, PAYLOAD
    FROM BRONZE.MLB_ROSTER_RAW
    QUALIFY ROW_NUMBER() OVER (PARTITION BY TEAM_ID, ROSTER_TYPE ORDER BY ROSTER_DATE DESC, _LOADED_AT DESC) = 1
)
SELECT
    l.TEAM_ID                                   AS MLB_TEAM_ID,
    m.FRANCHISE_ID,
    l.ROSTER_TYPE,
    l.ROSTER_DATE,
    r.value:person:id::INTEGER                  AS MLBAM_ID,
    r.value:person:fullName::STRING             AS PLAYER_NAME,
    r.value:jerseyNumber::STRING                AS JERSEY_NUMBER,
    r.value:position:abbreviation::STRING       AS POSITION,
    r.value:status:description::STRING          AS STATUS,
    x.PLAYER_ID,
    x.PLAYER_ID IS NOT NULL                     AS HAS_LEGACY_RECORD
FROM latest AS l,
     LATERAL FLATTEN(input => l.PAYLOAD:roster) AS r
LEFT JOIN SILVER.FRANCHISE_MLB_TEAM AS m ON m.MLB_TEAM_ID = l.TEAM_ID
LEFT JOIN SILVER.PLAYER_ID_XREF AS x     ON x.MLBAM_ID = r.value:person:id::INTEGER;
