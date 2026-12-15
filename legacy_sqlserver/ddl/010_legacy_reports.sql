-- Legacy reporting layer in SQL Server (T-SQL).
-- These views stand in for the reports, models, and applications that depend on the
-- legacy database today.  Each one is rebuilt as a GOLD table in Snowflake, and
-- bbdp.parity compares the two outputs before downstream consumers are cut over.

CREATE OR ALTER VIEW reports.vw_team_season_summary AS
SELECT
    t.yearID                                   AS season,
    t.teamID                                   AS team_id,
    t.franchID                                 AS franchise_id,
    t.name                                     AS team_name,
    t.lgID                                     AS league_id,
    t.divID                                    AS division_id,
    t.W                                        AS wins,
    t.L                                        AS losses,
    CAST(ROUND(1.0 * t.W / NULLIF(t.W + t.L, 0), 3) AS DECIMAL(6,3)) AS win_pct,
    t.R                                        AS runs_scored,
    t.RA                                       AS runs_allowed,
    t.R - t.RA                                 AS run_differential,
    -- FLOAT inputs: POWER keeps the scale of a DECIMAL argument, which would lose precision.
    CAST(ROUND((t.W + t.L) * POWER(CAST(t.R AS FLOAT), 1.83)
         / NULLIF(POWER(CAST(t.R AS FLOAT), 1.83) + POWER(CAST(t.RA AS FLOAT), 1.83), 0), 1) AS DECIMAL(6,1)) AS pythag_wins
FROM dbo.Teams AS t;

CREATE OR ALTER VIEW reports.vw_player_season_batting AS
WITH stints AS (
    -- A player traded mid-season has one row per stint; reports show one row per season.
    SELECT playerID, yearID,
           SUM(G) AS G, SUM(AB) AS AB, SUM(R) AS R, SUM(H) AS H, SUM(X2B) AS X2B, SUM(X3B) AS X3B,
           SUM(HR) AS HR, SUM(RBI) AS RBI, SUM(SB) AS SB, SUM(BB) AS BB, SUM(SO) AS SO,
           SUM(ISNULL(HBP, 0)) AS HBP, SUM(ISNULL(SF, 0)) AS SF, SUM(ISNULL(SH, 0)) AS SH,
           COUNT(*) AS stints
    FROM dbo.Batting
    GROUP BY playerID, yearID
)
SELECT
    s.playerID AS player_id,
    s.yearID   AS season,
    s.G AS games, s.AB AS at_bats, s.R AS runs, s.H AS hits, s.X2B AS doubles, s.X3B AS triples,
    s.HR AS home_runs, s.RBI AS rbi, s.SB AS stolen_bases, s.BB AS walks, s.SO AS strikeouts,
    s.AB + s.BB + s.HBP + s.SF + s.SH AS plate_appearances,
    CAST(ROUND(1.0 * s.H / NULLIF(s.AB, 0), 3) AS DECIMAL(6,3)) AS batting_avg,
    CAST(ROUND(1.0 * (s.H + s.BB + s.HBP) / NULLIF(s.AB + s.BB + s.HBP + s.SF, 0), 3) AS DECIMAL(6,3)) AS on_base_pct,
    CAST(ROUND(1.0 * (s.H + s.X2B + 2 * s.X3B + 3 * s.HR) / NULLIF(s.AB, 0), 3) AS DECIMAL(6,3)) AS slugging_pct,
    s.stints
FROM stints AS s;

CREATE OR ALTER VIEW reports.vw_team_season_hr_leaders AS
WITH ranked AS (
    SELECT b.yearID, t.franchID, b.teamID, b.playerID, b.HR,
           DENSE_RANK() OVER (PARTITION BY b.yearID, b.teamID ORDER BY b.HR DESC) AS hr_rank
    FROM dbo.Batting AS b
    JOIN dbo.Teams AS t ON t.yearID = b.yearID AND t.teamID = b.teamID
    WHERE b.HR > 0
)
SELECT yearID AS season, franchID AS franchise_id, teamID AS team_id, playerID AS player_id,
       HR AS home_runs, hr_rank
FROM ranked
WHERE hr_rank <= 3;
