-- {{gold}}.TEAM_SEASON_SUMMARY: rebuild of legacy reports.vw_team_season_summary,
-- extended with franchise, MLB team id, and postseason results.

CREATE OR REPLACE TABLE {{gold}}.TEAM_SEASON_SUMMARY AS
SELECT
    t.SEASON,
    t.TEAM_ID,
    t.FRANCHISE_ID,
    f.FRANCHISE_NAME,
    m.MLB_TEAM_ID,
    t.TEAM_NAME,
    t.LEAGUE_ID,
    t.DIVISION_ID,
    t.DIVISION_RANK,
    t.PARK_NAME,
    t.W                                                   AS WINS,
    t.L                                                   AS LOSSES,
    ROUND(t.W / NULLIF(t.W + t.L, 0), 3)                  AS WIN_PCT,
    t.R                                                   AS RUNS_SCORED,
    t.RA                                                  AS RUNS_ALLOWED,
    t.R - t.RA                                            AS RUN_DIFFERENTIAL,
    ROUND((t.W + t.L) * POWER(t.R, 1.83)
          / NULLIF(POWER(t.R, 1.83) + POWER(t.RA, 1.83), 0), 1) AS PYTHAG_WINS,
    t.HR                                                  AS HOME_RUNS,
    t.ERA,
    t.ATTENDANCE,
    t.WON_DIVISION,
    t.WON_WILD_CARD,
    t.WON_PENNANT,
    t.WON_WORLD_SERIES
FROM SILVER.TEAM_SEASONS AS t
LEFT JOIN SILVER.FRANCHISES AS f         ON f.FRANCHISE_ID = t.FRANCHISE_ID
LEFT JOIN SILVER.FRANCHISE_MLB_TEAM AS m ON m.FRANCHISE_ID = t.FRANCHISE_ID;

CREATE OR REPLACE TABLE {{gold}}.FRANCHISES AS
SELECT
    f.FRANCHISE_ID,
    f.FRANCHISE_NAME,
    f.IS_ACTIVE,
    m.MLB_TEAM_ID,
    m.CLUB_ABBREV,
    MIN(t.SEASON)                         AS FIRST_SEASON,
    MAX(t.SEASON)                         AS LAST_SEASON,
    SUM(CASE WHEN t.WON_WORLD_SERIES THEN 1 ELSE 0 END) AS WORLD_SERIES_TITLES,
    SUM(CASE WHEN t.WON_PENNANT THEN 1 ELSE 0 END)      AS PENNANTS
FROM SILVER.FRANCHISES AS f
JOIN SILVER.TEAM_SEASONS AS t            ON t.FRANCHISE_ID = f.FRANCHISE_ID
LEFT JOIN SILVER.FRANCHISE_MLB_TEAM AS m ON m.FRANCHISE_ID = f.FRANCHISE_ID
GROUP BY f.FRANCHISE_ID, f.FRANCHISE_NAME, f.IS_ACTIVE, m.MLB_TEAM_ID, m.CLUB_ABBREV;
