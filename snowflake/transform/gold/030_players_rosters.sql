-- {{gold}}.DIM_PLAYER, {{gold}}.TEAM_ROSTERS, {{gold}}.TEAM_SEASON_HR_LEADERS, {{gold}}.SCOUTING_LATEST

-- Primary position per player-team-season = the position with the most games.
--
-- Participation is recorded separately from position (SR-001).  The primary position does not
-- say whether a player batted or pitched: a two-way player is a DH by games but also pitched,
-- and position players sometimes pitch.  BATTING_GAMES and PITCHING_GAMES say which roster
-- tables a player belongs in, and a player who did both appears in both.
CREATE OR REPLACE TABLE {{gold}}.TEAM_ROSTERS AS
WITH positions AS (
    SELECT PLAYER_ID, SEASON, TEAM_ID, G_ALL, GS, G_BATTING, pos, games
    FROM SILVER.APPEARANCES
    UNPIVOT (games FOR pos IN (G_P, G_C, G_1B, G_2B, G_3B, G_SS, G_LF, G_CF, G_RF, G_DH))
),
primary_pos AS (
    SELECT PLAYER_ID, SEASON, TEAM_ID, G_ALL, GS, G_BATTING,
           CASE WHEN games = 0 THEN NULL ELSE REPLACE(pos, 'G_', '') END AS PRIMARY_POSITION
    FROM positions
    QUALIFY ROW_NUMBER() OVER (PARTITION BY PLAYER_ID, SEASON, TEAM_ID ORDER BY games DESC, pos) = 1
)
SELECT
    pp.SEASON,
    pp.TEAM_ID,
    ts.FRANCHISE_ID,
    pp.PLAYER_ID,
    pe.NAME_FIRST || ' ' || pe.NAME_LAST AS PLAYER_NAME,
    pp.PRIMARY_POSITION,
    -- Games are counted within their own domain (SR-002).  GAMES and GAMES_STARTED are overall
    -- appearances at any position; pitching games and starts come from the pitching record.
    pp.G_ALL                             AS GAMES,                  -- all games played
    pp.GS                                AS GAMES_STARTED,          -- games started at any position
    COALESCE(pp.G_BATTING, b.G)          AS BATTING_GAMES,          -- games batted (appearances; batting record if absent)
    p.G                                  AS PITCHING_GAMES,         -- games pitched
    p.GS                                 AS PITCHING_GAMES_STARTED, -- games started as pitcher
    b.AB  AS AT_BATS, b.H AS HITS, b.HR AS HOME_RUNS, b.RBI, b.BB AS WALKS, b.SO AS STRIKEOUTS,
    ROUND(b.H / NULLIF(b.AB, 0), 3)      AS BATTING_AVG,
    p.W   AS PITCHING_WINS, p.L AS PITCHING_LOSSES, p.SV AS SAVES,
    p.IP_OUTS,
    (FLOOR(p.IP_OUTS / 3) + MOD(p.IP_OUTS, 3) / 10)::NUMBER(7, 1) AS INNINGS_PITCHED,  -- baseball notation (19 outs = 6.1)
    ROUND(27.0 * p.ER / NULLIF(p.IP_OUTS, 0), 2) AS ERA,
    p.SO                                 AS PITCHING_STRIKEOUTS
FROM primary_pos AS pp
JOIN SILVER.TEAM_SEASONS AS ts ON ts.SEASON = pp.SEASON AND ts.TEAM_ID = pp.TEAM_ID
LEFT JOIN SILVER.PEOPLE AS pe  ON pe.PLAYER_ID = pp.PLAYER_ID
LEFT JOIN (SELECT PLAYER_ID, SEASON, TEAM_ID, SUM(G) AS G, SUM(AB) AS AB, SUM(H) AS H, SUM(HR) AS HR, SUM(RBI) AS RBI,
                  SUM(BB) AS BB, SUM(SO) AS SO
           FROM SILVER.BATTING GROUP BY PLAYER_ID, SEASON, TEAM_ID) AS b
       ON b.PLAYER_ID = pp.PLAYER_ID AND b.SEASON = pp.SEASON AND b.TEAM_ID = pp.TEAM_ID
LEFT JOIN (SELECT PLAYER_ID, SEASON, TEAM_ID, SUM(G) AS G, SUM(GS) AS GS, SUM(W) AS W, SUM(L) AS L, SUM(SV) AS SV, SUM(IP_OUTS) AS IP_OUTS,
                  SUM(ER) AS ER, SUM(SO) AS SO
           FROM SILVER.PITCHING GROUP BY PLAYER_ID, SEASON, TEAM_ID) AS p
       ON p.PLAYER_ID = pp.PLAYER_ID AND p.SEASON = pp.SEASON AND p.TEAM_ID = pp.TEAM_ID;

-- Team attributes are kept separate because they answer different questions:
--   LAST_TEAM_ID      the team of the player's most recent playing stint (a player traded in
--                     his last season belongs to the team he finished with, whatever the
--                     games split); from the stint order in batting and pitching
--   PRIMARY_TEAM_ID   the team he appeared for most in that last season
--   CURRENT_TEAM_ID   current roster membership, with ROSTER_AS_OF_DATE; filled from the MLB
--                     Stats API rosters by 040_current_rosters.sql (also on roster-only releases)
CREATE OR REPLACE TABLE {{gold}}.DIM_PLAYER AS
WITH career_position AS (
    SELECT PLAYER_ID, PRIMARY_POSITION
    FROM (SELECT PLAYER_ID, PRIMARY_POSITION, SUM(GAMES) AS GAMES
          FROM {{gold}}.TEAM_ROSTERS WHERE PRIMARY_POSITION IS NOT NULL
          GROUP BY PLAYER_ID, PRIMARY_POSITION)
    QUALIFY ROW_NUMBER() OVER (PARTITION BY PLAYER_ID ORDER BY GAMES DESC NULLS LAST, PRIMARY_POSITION) = 1
),
latest_stint AS (
    SELECT PLAYER_ID, SEASON AS LAST_SEASON, TEAM_ID AS LAST_TEAM_ID
    FROM (SELECT PLAYER_ID, SEASON, STINT, TEAM_ID FROM SILVER.BATTING
          UNION ALL
          SELECT PLAYER_ID, SEASON, STINT, TEAM_ID FROM SILVER.PITCHING)
    QUALIFY ROW_NUMBER() OVER (PARTITION BY PLAYER_ID ORDER BY SEASON DESC, STINT DESC) = 1
),
primary_team AS (
    SELECT r.PLAYER_ID, r.TEAM_ID AS PRIMARY_TEAM_ID, r.FRANCHISE_ID AS PRIMARY_FRANCHISE_ID
    FROM {{gold}}.TEAM_ROSTERS AS r
    JOIN latest_stint AS l ON l.PLAYER_ID = r.PLAYER_ID AND l.LAST_SEASON = r.SEASON
    -- ties on games go to the team he finished with
    QUALIFY ROW_NUMBER() OVER (PARTITION BY r.PLAYER_ID
                               ORDER BY r.GAMES DESC NULLS LAST, IFF(r.TEAM_ID = l.LAST_TEAM_ID, 0, 1), r.TEAM_ID) = 1
)
SELECT
    p.PLAYER_ID,
    p.NAME_FIRST,
    p.NAME_LAST,
    p.NAME_FIRST || ' ' || p.NAME_LAST   AS PLAYER_NAME,
    p.NAME_GIVEN,
    p.BIRTH_DATE,
    p.BIRTH_CITY,
    p.BIRTH_STATE,
    p.BIRTH_COUNTRY,
    p.HEIGHT_IN,
    p.WEIGHT_LB,
    p.BATS,
    p.THROWS,
    p.DEBUT_DATE,
    p.FINAL_GAME_DATE,
    cp.PRIMARY_POSITION,
    ls.LAST_SEASON,
    ls.LAST_TEAM_ID,
    lts.FRANCHISE_ID                     AS LAST_FRANCHISE_ID,
    pt.PRIMARY_TEAM_ID,
    pt.PRIMARY_FRANCHISE_ID,
    NULL::VARCHAR(3)                     AS CURRENT_TEAM_ID,
    NULL::VARCHAR(3)                     AS CURRENT_FRANCHISE_ID,
    NULL::INTEGER                        AS CURRENT_MLB_TEAM_ID,
    NULL::DATE                           AS ROSTER_AS_OF_DATE,
    x.MLBAM_ID,
    x.FANGRAPHS_ID,
    x.BBREF_ID,
    x.RETRO_ID,
    x.MATCH_METHOD                       AS ID_MATCH_METHOD,
    x.BIRTH_YEAR_AGREES                  AS ID_BIRTH_YEAR_AGREES
FROM SILVER.PEOPLE AS p
LEFT JOIN SILVER.PLAYER_ID_XREF AS x ON x.PLAYER_ID = p.PLAYER_ID
LEFT JOIN career_position AS cp      ON cp.PLAYER_ID = p.PLAYER_ID
LEFT JOIN latest_stint AS ls         ON ls.PLAYER_ID = p.PLAYER_ID
LEFT JOIN SILVER.TEAM_SEASONS AS lts ON lts.SEASON = ls.LAST_SEASON AND lts.TEAM_ID = ls.LAST_TEAM_ID
LEFT JOIN primary_team AS pt         ON pt.PLAYER_ID = p.PLAYER_ID;

-- Rebuild of legacy reports.vw_team_season_hr_leaders (top three per team-season), with one
-- correction: a player's stints with the same team in one season (traded away and back) are
-- combined before ranking.  The legacy view ranks each stint separately, which can list a
-- player twice and rank him below his true total.  bbdp/parity.py records the resulting
-- difference as an approved correction, and the business-rule checks verify the totals.
CREATE OR REPLACE TABLE {{gold}}.TEAM_SEASON_HR_LEADERS AS
WITH team_totals AS (
    SELECT SEASON, TEAM_ID, PLAYER_ID, SUM(HR) AS HR, COUNT(*) AS STINTS
    FROM SILVER.BATTING
    GROUP BY SEASON, TEAM_ID, PLAYER_ID
)
SELECT b.SEASON, ts.FRANCHISE_ID, b.TEAM_ID, b.PLAYER_ID, b.HR AS HOME_RUNS, b.STINTS,
       DENSE_RANK() OVER (PARTITION BY b.SEASON, b.TEAM_ID ORDER BY b.HR DESC) AS HR_RANK
FROM team_totals AS b
JOIN SILVER.TEAM_SEASONS AS ts ON ts.SEASON = b.SEASON AND ts.TEAM_ID = b.TEAM_ID
WHERE b.HR > 0
QUALIFY HR_RANK <= 3;

-- Latest scouting report per player (SYNTHETIC demonstration data).  The publish step grants
-- this table to BASEBALL_SCOUTING_READER only, not to the general application role.
CREATE OR REPLACE TABLE {{gold}}.SCOUTING_LATEST AS
SELECT
    s.PLAYER_ID, s.REPORT_ID, s.REPORT_DATE, s.REPORT_TYPE, s.SCOUT_ID, s.ROLE,
    s.HIT_GRADE, s.POWER_GRADE, s.RUN_GRADE, s.FIELD_GRADE, s.ARM_GRADE,
    s.FASTBALL_GRADE, s.COMMAND_GRADE, s.FUTURE_VALUE,
    COUNT(*) OVER (PARTITION BY s.PLAYER_ID) AS REPORTS_ON_FILE,
    s.IS_SYNTHETIC
FROM SCOUTING.SCOUTING_REPORTS AS s
QUALIFY ROW_NUMBER() OVER (PARTITION BY s.PLAYER_ID ORDER BY s.REPORT_DATE DESC, s.REPORT_ID) = 1;

-- Identifier exceptions for data stewards, exposed to the app's data health page.
CREATE OR REPLACE TABLE {{gold}}.PLAYER_ID_EXCEPTIONS AS
SELECT * FROM SILVER.PLAYER_ID_EXCEPTIONS;
