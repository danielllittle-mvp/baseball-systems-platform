-- GOLD player-season and career tables.
-- PLAYER_SEASON_BATTING rebuilds legacy reports.vw_player_season_batting (one row per
-- player per season, stints combined) and adds OPS and the teams played for.

CREATE OR REPLACE TABLE {{gold}}.PLAYER_SEASON_BATTING AS
WITH stints AS (
    SELECT
        PLAYER_ID, SEASON,
        SUM(G) AS G, SUM(AB) AS AB, SUM(R) AS R, SUM(H) AS H, SUM(DOUBLES) AS DOUBLES,
        SUM(TRIPLES) AS TRIPLES, SUM(HR) AS HR, SUM(RBI) AS RBI, SUM(SB) AS SB, SUM(CS) AS CS,
        SUM(BB) AS BB, SUM(SO) AS SO,
        -- Metric-specific default: hit by pitch, sacrifice flies and sacrifice hits were not
        -- recorded in many early seasons.  Plate appearances and on-base percentage count an
        -- unrecorded value as zero (the legacy report's definition); every other statistic,
        -- strikeouts included, stays NULL when the source did not record it.
        SUM(COALESCE(HBP, 0)) AS HBP, SUM(COALESCE(SF, 0)) AS SF, SUM(COALESCE(SH, 0)) AS SH,
        COUNT(*) AS STINTS,
        LISTAGG(TEAM_ID, '/') WITHIN GROUP (ORDER BY STINT) AS TEAMS,
        MAX_BY(TEAM_ID, STINT) AS LAST_TEAM_ID
    FROM SILVER.BATTING
    GROUP BY PLAYER_ID, SEASON
)
SELECT
    s.PLAYER_ID,
    s.SEASON,
    s.TEAMS,
    s.LAST_TEAM_ID,
    ts.FRANCHISE_ID                                                    AS LAST_FRANCHISE_ID,
    s.G                                                                AS GAMES,
    s.AB + s.BB + s.HBP + s.SF + s.SH                                  AS PLATE_APPEARANCES,
    s.AB                                                               AS AT_BATS,
    s.R                                                                AS RUNS,
    s.H                                                                AS HITS,
    s.DOUBLES, s.TRIPLES,
    s.HR                                                               AS HOME_RUNS,
    s.RBI,
    s.SB                                                               AS STOLEN_BASES,
    s.CS                                                               AS CAUGHT_STEALING,
    s.BB                                                               AS WALKS,
    s.SO                                                               AS STRIKEOUTS,
    s.HBP                                                              AS HIT_BY_PITCH,
    ROUND(s.H / NULLIF(s.AB, 0), 3)                                    AS BATTING_AVG,
    ROUND((s.H + s.BB + s.HBP) / NULLIF(s.AB + s.BB + s.HBP + s.SF, 0), 3) AS ON_BASE_PCT,
    ROUND((s.H + s.DOUBLES + 2 * s.TRIPLES + 3 * s.HR) / NULLIF(s.AB, 0), 3) AS SLUGGING_PCT,
    ROUND((s.H + s.BB + s.HBP) / NULLIF(s.AB + s.BB + s.HBP + s.SF, 0)
          + (s.H + s.DOUBLES + 2 * s.TRIPLES + 3 * s.HR) / NULLIF(s.AB, 0), 3) AS OPS,
    s.STINTS
FROM stints AS s
LEFT JOIN SILVER.TEAM_SEASONS AS ts ON ts.SEASON = s.SEASON AND ts.TEAM_ID = s.LAST_TEAM_ID;

CREATE OR REPLACE TABLE {{gold}}.PLAYER_SEASON_PITCHING AS
WITH stints AS (
    SELECT
        PLAYER_ID, SEASON,
        SUM(W) AS W, SUM(L) AS L, SUM(G) AS G, SUM(GS) AS GS, SUM(SV) AS SV,
        SUM(IP_OUTS) AS IP_OUTS, SUM(H) AS H, SUM(ER) AS ER, SUM(HR) AS HR, SUM(BB) AS BB,
        SUM(SO) AS SO, SUM(HBP) AS HBP, SUM(BATTERS_FACED) AS BATTERS_FACED,
        COUNT(*) AS STINTS,
        LISTAGG(TEAM_ID, '/') WITHIN GROUP (ORDER BY STINT) AS TEAMS,
        MAX_BY(TEAM_ID, STINT) AS LAST_TEAM_ID
    FROM SILVER.PITCHING
    GROUP BY PLAYER_ID, SEASON
)
SELECT
    s.PLAYER_ID,
    s.SEASON,
    s.TEAMS,
    s.LAST_TEAM_ID,
    ts.FRANCHISE_ID                                          AS LAST_FRANCHISE_ID,
    s.W AS WINS, s.L AS LOSSES, s.G AS GAMES, s.GS AS GAMES_STARTED, s.SV AS SAVES,
    s.IP_OUTS,                                               -- exact; use for any arithmetic
    -- Baseball notation: the digit after the point is outs, not tenths (19 outs = 6.1, not 6.3).
    -- For display only; rates below are computed from IP_OUTS.
    (FLOOR(s.IP_OUTS / 3) + MOD(s.IP_OUTS, 3) / 10)::NUMBER(7, 1) AS INNINGS_PITCHED,
    s.H AS HITS_ALLOWED, s.ER AS EARNED_RUNS, s.HR AS HOME_RUNS_ALLOWED,
    s.BB AS WALKS, s.SO AS STRIKEOUTS, s.BATTERS_FACED,
    ROUND(27.0 * s.ER / NULLIF(s.IP_OUTS, 0), 2)             AS ERA,
    ROUND(3.0 * (s.BB + s.H) / NULLIF(s.IP_OUTS, 0), 2)      AS WHIP,
    ROUND(27.0 * s.SO / NULLIF(s.IP_OUTS, 0), 1)             AS K_PER_9,
    ROUND(27.0 * s.BB / NULLIF(s.IP_OUTS, 0), 1)             AS BB_PER_9,
    ROUND(s.SO / NULLIF(s.BATTERS_FACED, 0), 3)              AS K_PCT,
    s.STINTS
FROM stints AS s
LEFT JOIN SILVER.TEAM_SEASONS AS ts ON ts.SEASON = s.SEASON AND ts.TEAM_ID = s.LAST_TEAM_ID;

CREATE OR REPLACE TABLE {{gold}}.PLAYER_CAREER_BATTING AS
SELECT
    PLAYER_ID,
    MIN(SEASON) AS FIRST_SEASON, MAX(SEASON) AS LAST_SEASON, COUNT(*) AS SEASONS,
    SUM(GAMES) AS GAMES, SUM(PLATE_APPEARANCES) AS PLATE_APPEARANCES, SUM(AT_BATS) AS AT_BATS,
    SUM(HITS) AS HITS, SUM(DOUBLES) AS DOUBLES, SUM(TRIPLES) AS TRIPLES, SUM(HOME_RUNS) AS HOME_RUNS,
    SUM(RBI) AS RBI, SUM(STOLEN_BASES) AS STOLEN_BASES, SUM(WALKS) AS WALKS, SUM(STRIKEOUTS) AS STRIKEOUTS,
    ROUND(SUM(HITS) / NULLIF(SUM(AT_BATS), 0), 3) AS BATTING_AVG,
    ROUND((SUM(HITS) + SUM(WALKS) + SUM(HIT_BY_PITCH))
          / NULLIF(SUM(PLATE_APPEARANCES), 0), 3) AS ON_BASE_PCT_APPROX,
    ROUND((SUM(HITS) + SUM(DOUBLES) + 2 * SUM(TRIPLES) + 3 * SUM(HOME_RUNS)) / NULLIF(SUM(AT_BATS), 0), 3) AS SLUGGING_PCT
FROM {{gold}}.PLAYER_SEASON_BATTING
GROUP BY PLAYER_ID;

CREATE OR REPLACE TABLE {{gold}}.PLAYER_CAREER_PITCHING AS
SELECT
    PLAYER_ID,
    MIN(SEASON) AS FIRST_SEASON, MAX(SEASON) AS LAST_SEASON, COUNT(*) AS SEASONS,
    SUM(WINS) AS WINS, SUM(LOSSES) AS LOSSES, SUM(GAMES) AS GAMES, SUM(GAMES_STARTED) AS GAMES_STARTED,
    SUM(SAVES) AS SAVES, SUM(IP_OUTS) AS IP_OUTS,
    (FLOOR(SUM(IP_OUTS) / 3) + MOD(SUM(IP_OUTS), 3) / 10)::NUMBER(7, 1) AS INNINGS_PITCHED,  -- baseball notation
    SUM(STRIKEOUTS) AS STRIKEOUTS,
    SUM(WALKS) AS WALKS,
    ROUND(27.0 * SUM(EARNED_RUNS) / NULLIF(SUM(IP_OUTS), 0), 2) AS ERA,
    ROUND(3.0 * (SUM(WALKS) + SUM(HITS_ALLOWED)) / NULLIF(SUM(IP_OUTS), 0), 2) AS WHIP
FROM {{gold}}.PLAYER_SEASON_PITCHING
GROUP BY PLAYER_ID;
