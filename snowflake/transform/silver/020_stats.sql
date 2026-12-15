-- SILVER stat tables: typed, one row per natural key, from the reconciled batch.
--
-- Unknown stays unknown.  A statistic the source did not record (strikeouts, caught
-- stealing, hit by pitch and others are blank for many early seasons) is NULL here, not
-- zero; a recorded zero stays zero.  Text that fails to convert is caught before this point
-- by the bronze_numeric_values_* checks, so a NULL here always means "not recorded".
-- Defaults, where a statistic's definition needs one, are applied per metric in gold.

CREATE OR REPLACE TABLE SILVER.BATTING AS
SELECT
    TRIM(PLAYERID) AS PLAYER_ID,
    TRY_CAST(YEARID AS INTEGER) AS SEASON,
    TRY_CAST(STINT AS INTEGER)  AS STINT,
    TRIM(TEAMID)   AS TEAM_ID,
    TRIM(LGID)     AS LEAGUE_ID,
    TRY_CAST(G AS INTEGER)        AS G,
    TRY_CAST(AB AS INTEGER)       AS AB,
    TRY_CAST(R AS INTEGER)        AS R,
    TRY_CAST(H AS INTEGER)        AS H,
    TRY_CAST(X2B AS INTEGER)      AS DOUBLES,
    TRY_CAST(X3B AS INTEGER)      AS TRIPLES,
    TRY_CAST(HR AS INTEGER)       AS HR,
    TRY_CAST(RBI AS INTEGER)      AS RBI,
    TRY_CAST(SB AS INTEGER)       AS SB,
    TRY_CAST(CS AS INTEGER)       AS CS,
    TRY_CAST(BB AS INTEGER)       AS BB,
    TRY_CAST(SO AS INTEGER)       AS SO,
    TRY_CAST(IBB AS INTEGER)      AS IBB,
    TRY_CAST(HBP AS INTEGER)      AS HBP,
    TRY_CAST(SH AS INTEGER)       AS SH,
    TRY_CAST(SF AS INTEGER)       AS SF,
    TRY_CAST(GIDP AS INTEGER)     AS GIDP
FROM SILVER.STG_LAHMAN_BATTING;  -- one valid row per key (bbdp/record_policy.py)

CREATE OR REPLACE TABLE SILVER.PITCHING AS
SELECT
    TRIM(PLAYERID) AS PLAYER_ID,
    TRY_CAST(YEARID AS INTEGER) AS SEASON,
    TRY_CAST(STINT AS INTEGER)  AS STINT,
    TRIM(TEAMID)   AS TEAM_ID,
    TRIM(LGID)     AS LEAGUE_ID,
    TRY_CAST(W AS INTEGER)          AS W,
    TRY_CAST(L AS INTEGER)          AS L,
    TRY_CAST(G AS INTEGER)          AS G,
    TRY_CAST(GS AS INTEGER)         AS GS,
    TRY_CAST(CG AS INTEGER)         AS CG,
    TRY_CAST(SHO AS INTEGER)        AS SHO,
    TRY_CAST(SV AS INTEGER)         AS SV,
    TRY_CAST(IPOUTS AS INTEGER)     AS IP_OUTS,
    TRY_CAST(H AS INTEGER)          AS H,
    TRY_CAST(ER AS INTEGER)         AS ER,
    TRY_CAST(HR AS INTEGER)         AS HR,
    TRY_CAST(BB AS INTEGER)         AS BB,
    TRY_CAST(SO AS INTEGER)         AS SO,
    TRY_CAST(HBP AS INTEGER)        AS HBP,
    TRY_CAST(BFP AS INTEGER)        AS BATTERS_FACED,
    TRY_CAST(R AS INTEGER)          AS R
FROM SILVER.STG_LAHMAN_PITCHING;  -- one valid row per key (bbdp/record_policy.py)

CREATE OR REPLACE TABLE SILVER.FIELDING AS
SELECT
    TRIM(PLAYERID) AS PLAYER_ID,
    TRY_CAST(YEARID AS INTEGER) AS SEASON,
    TRY_CAST(STINT AS INTEGER)  AS STINT,
    TRIM(TEAMID)   AS TEAM_ID,
    UPPER(TRIM(POS)) AS POSITION,
    TRY_CAST(G AS INTEGER)           AS G,
    TRY_CAST(GS AS INTEGER)          AS GS,
    TRY_CAST(INNOUTS AS INTEGER)     AS INN_OUTS,
    TRY_CAST(PO AS INTEGER)          AS PO,
    TRY_CAST(A AS INTEGER)           AS A,
    TRY_CAST(E AS INTEGER)           AS E,
    TRY_CAST(DP AS INTEGER)          AS DP
FROM SILVER.STG_LAHMAN_FIELDING;  -- one valid row per key (bbdp/record_policy.py)

CREATE OR REPLACE TABLE SILVER.APPEARANCES AS
SELECT
    TRIM(PLAYERID) AS PLAYER_ID,
    TRY_CAST(YEARID AS INTEGER) AS SEASON,
    TRIM(TEAMID)   AS TEAM_ID,
    TRY_CAST(G_ALL AS INTEGER)     AS G_ALL,
    TRY_CAST(GS AS INTEGER)        AS GS,
    TRY_CAST(G_BATTING AS INTEGER) AS G_BATTING,
    TRY_CAST(G_P AS INTEGER)       AS G_P,
    TRY_CAST(G_C AS INTEGER)       AS G_C,
    TRY_CAST(G_1B AS INTEGER)      AS G_1B,
    TRY_CAST(G_2B AS INTEGER)      AS G_2B,
    TRY_CAST(G_3B AS INTEGER)      AS G_3B,
    TRY_CAST(G_SS AS INTEGER)      AS G_SS,
    TRY_CAST(G_LF AS INTEGER)      AS G_LF,
    TRY_CAST(G_CF AS INTEGER)      AS G_CF,
    TRY_CAST(G_RF AS INTEGER)      AS G_RF,
    TRY_CAST(G_DH AS INTEGER)      AS G_DH
FROM SILVER.STG_LAHMAN_APPEARANCES;  -- one valid row per key (bbdp/record_policy.py)

-- Scouting reports live in their own schema, readable only by BASEBALL_SCOUTING_READER
-- (and engineering), so general research access to SILVER does not include them.
CREATE OR REPLACE TABLE SCOUTING.SCOUTING_REPORTS AS
SELECT
    REPORT_ID,
    TRIM(PLAYER_ID)                          AS PLAYER_ID,
    SCOUT_ID,
    TRY_CAST(REPORT_DATE AS DATE)            AS REPORT_DATE,
    REPORT_TYPE,
    ROLE,
    TRY_CAST(HIT_GRADE AS INTEGER)           AS HIT_GRADE,
    TRY_CAST(POWER_GRADE AS INTEGER)         AS POWER_GRADE,
    TRY_CAST(RUN_GRADE AS INTEGER)           AS RUN_GRADE,
    TRY_CAST(FIELD_GRADE AS INTEGER)         AS FIELD_GRADE,
    TRY_CAST(ARM_GRADE AS INTEGER)           AS ARM_GRADE,
    TRY_CAST(FASTBALL_GRADE AS INTEGER)      AS FASTBALL_GRADE,
    TRY_CAST(COMMAND_GRADE AS INTEGER)       AS COMMAND_GRADE,
    TRY_CAST(FUTURE_VALUE AS INTEGER)        AS FUTURE_VALUE,
    TRUE                                     AS IS_SYNTHETIC
FROM SILVER.STG_SCOUTING_REPORTS;  -- one valid row per key (bbdp/record_policy.py)
