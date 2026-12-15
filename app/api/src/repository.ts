// All SQL the API runs lives here, shared by the REST routes, the GraphQL resolvers,
// and the AI assistant's tools, so every interface returns the same numbers.
// Values are always bound parameters; the only interpolated pieces are column names
// chosen from fixed allow-lists and integers already validated by zod.
import type { Cache } from './cache.js';

/**
 * The movers tables arrive with the first pipeline run after the feature ships.  Until then
 * Snowflake reports a missing object, which is answered as "not published yet" rather than as
 * an internal error.  Any other failure is passed on unchanged.
 */
async function notYetPublished<T>(query: Promise<T>): Promise<T> {
  try {
    return await query;
  } catch (err) {
    throw isMissingObject(err) ? new NotPublishedError(err) : err;
  }
}
import { isMissingObject, NotPublishedError, type DataSource, type Row } from './db/types.js';

interface StatSpec {
  column: string;
  order: 'ASC' | 'DESC';
  rate: boolean;
  label: string;
}

export const BATTING_STATS = {
  hr: { column: 'HOME_RUNS', order: 'DESC', rate: false, label: 'Home runs' },
  avg: { column: 'BATTING_AVG', order: 'DESC', rate: true, label: 'Batting average' },
  obp: { column: 'ON_BASE_PCT', order: 'DESC', rate: true, label: 'On-base percentage' },
  slg: { column: 'SLUGGING_PCT', order: 'DESC', rate: true, label: 'Slugging percentage' },
  ops: { column: 'OPS', order: 'DESC', rate: true, label: 'OPS' },
  hits: { column: 'HITS', order: 'DESC', rate: false, label: 'Hits' },
  rbi: { column: 'RBI', order: 'DESC', rate: false, label: 'RBI' },
  sb: { column: 'STOLEN_BASES', order: 'DESC', rate: false, label: 'Stolen bases' },
} as const satisfies Record<string, StatSpec>;

export const PITCHING_STATS = {
  era: { column: 'ERA', order: 'ASC', rate: true, label: 'ERA' },
  whip: { column: 'WHIP', order: 'ASC', rate: true, label: 'WHIP' },
  k9: { column: 'K_PER_9', order: 'DESC', rate: true, label: 'Strikeouts per 9' },
  so: { column: 'STRIKEOUTS', order: 'DESC', rate: false, label: 'Strikeouts' },
  wins: { column: 'WINS', order: 'DESC', rate: false, label: 'Wins' },
  saves: { column: 'SAVES', order: 'DESC', rate: false, label: 'Saves' },
} as const satisfies Record<string, StatSpec>;

export type BattingStat = keyof typeof BATTING_STATS;
export type PitchingStat = keyof typeof PITCHING_STATS;

/**
 * Performance movers: season-over-season change in a metric (GOLD.PLAYER_*_CHANGES).  "better"
 * says which way is an improvement: higher OPS is better, lower ERA is.
 */
interface MoverSpec { column: string; better: 'higher' | 'lower'; label: string }

export const BATTING_MOVER_STATS = {
  ops: { column: 'OPS', better: 'higher', label: 'OPS' },
  obp: { column: 'ON_BASE_PCT', better: 'higher', label: 'On-base percentage' },
  slg: { column: 'SLUGGING_PCT', better: 'higher', label: 'Slugging percentage' },
  avg: { column: 'BATTING_AVG', better: 'higher', label: 'Batting average' },
} as const satisfies Record<string, MoverSpec>;

export const PITCHING_MOVER_STATS = {
  era: { column: 'ERA', better: 'lower', label: 'ERA' },
  whip: { column: 'WHIP', better: 'lower', label: 'WHIP' },
  k9: { column: 'K_PER_9', better: 'higher', label: 'Strikeouts per 9' },
} as const satisfies Record<string, MoverSpec>;

export type MoverDirection = 'improving' | 'declining';
export interface BattingMoverParams {
  season: number; stat: keyof typeof BATTING_MOVER_STATS; direction: MoverDirection; minPa: number; limit: number;
}
export interface PitchingMoverParams {
  season: number; stat: keyof typeof PITCHING_MOVER_STATS; direction: MoverDirection; minIp: number; limit: number;
}

/** The filter and order for movers in one direction: an improving list holds only players who improved. */
function moverOrder(spec: MoverSpec, direction: MoverDirection): { filter: string; order: 'ASC' | 'DESC' } {
  const increasing = (spec.better === 'higher') === (direction === 'improving');
  return increasing ? { filter: '> 0', order: 'DESC' } : { filter: '< 0', order: 'ASC' };
}

export interface BattingLeaderParams { season: number; stat: BattingStat; minPa: number; limit: number }
export interface PitchingLeaderParams { season: number; stat: PitchingStat; minIp: number; limit: number }

/** What the caller may see beyond general data; derived from the user's roles. */
export interface Access {
  scouting: boolean;
}
export const GENERAL_ACCESS: Access = { scouting: false };

/**
 * @param db        general connection (BASEBALL_APP_READER: GOLD and OPS, never scouting)
 * @param scoutingDb connection with BASEBALL_SCOUTING_READER, used only for callers with scouting access
 */
export function createRepository(
  db: DataSource,
  cache: Cache,
  scoutingDb: DataSource | null = null,
  /** The live GOLD release id; cache keys carry it, so entries never cross releases. */
  currentRelease: () => string | null = () => null,
) {
  const scoutingSource = (access: Access) => (access.scouting ? scoutingDb : null);
  const cached = <T>(key: string, fn: () => Promise<T>) => cache.wrap(`${currentRelease() ?? 'unknown'}:${key}`, fn);

  return {
    async seasons(): Promise<number[]> {
      const rows = await cached('seasons', () =>
        db.query<{ season: number }>('SELECT DISTINCT SEASON FROM GOLD.TEAM_SEASON_SUMMARY ORDER BY SEASON DESC'),
      );
      return rows.map((r) => r.season);
    },

    async searchPlayers({ q, limit, offset }: { q: string; limit: number; offset: number }) {
      const pattern = `%${q.toLowerCase()}%`;
      const where = 'WHERE LOWER(PLAYER_NAME) LIKE ? OR LOWER(PLAYER_ID) LIKE ?';
      const [rows, total] = await Promise.all([
        db.query(
          `SELECT PLAYER_ID, PLAYER_NAME, PRIMARY_POSITION, BATS, THROWS, DEBUT_DATE, LAST_SEASON,
                  LAST_TEAM_ID, LAST_FRANCHISE_ID, PRIMARY_TEAM_ID, CURRENT_TEAM_ID, ROSTER_AS_OF_DATE, MLBAM_ID
           FROM GOLD.DIM_PLAYER ${where}
           ORDER BY LAST_SEASON DESC NULLS LAST, PLAYER_NAME
           LIMIT ${limit} OFFSET ${offset}`,
          [pattern, pattern],
        ),
        db.query<{ n: number }>(`SELECT COUNT(*) AS N FROM GOLD.DIM_PLAYER ${where}`, [pattern, pattern]),
      ]);
      return { rows, total: total[0]?.n ?? 0, limit, offset };
    },

    /** Batch lookup used by GraphQL DataLoader to avoid one query per roster row. */
    async playersByIds(ids: readonly string[]): Promise<Row[]> {
      if (ids.length === 0) return [];
      const placeholders = ids.map(() => '?').join(', ');
      return db.query(`SELECT * FROM GOLD.DIM_PLAYER WHERE PLAYER_ID IN (${placeholders})`, [...ids]);
    },

    /**
     * Batch season lookup used by GraphQL DataLoaders (SR-003): one query for every player in a
     * request, not one per player and field.  Ids are de-duplicated and sorted so the statement
     * is the same for the same set of players.
     */
    async seasonsByPlayers(kind: 'batting' | 'pitching', ids: readonly string[]): Promise<Map<string, Row[]>> {
      const unique = [...new Set(ids)].sort();
      const byPlayer = new Map<string, Row[]>(unique.map((id) => [id, []]));
      if (unique.length === 0) return byPlayer;
      const table = kind === 'batting' ? 'GOLD.PLAYER_SEASON_BATTING' : 'GOLD.PLAYER_SEASON_PITCHING';
      const rows = await db.query(
        `SELECT * FROM ${table} WHERE PLAYER_ID IN (${unique.map(() => '?').join(', ')}) ORDER BY PLAYER_ID, SEASON`,
        unique,
      );
      for (const row of rows) byPlayer.get(String(row.playerId))?.push(row);
      return byPlayer;
    },

    async player(playerId: string, access: Access = GENERAL_ACCESS) {
      const [profile] = await db.query('SELECT * FROM GOLD.DIM_PLAYER WHERE PLAYER_ID = ?', [playerId]);
      if (!profile) return null;
      const scoutingDb = scoutingSource(access);
      const [[batting], [pitching], scoutingRows] = await Promise.all([
        db.query('SELECT * FROM GOLD.PLAYER_CAREER_BATTING WHERE PLAYER_ID = ?', [playerId]),
        db.query('SELECT * FROM GOLD.PLAYER_CAREER_PITCHING WHERE PLAYER_ID = ?', [playerId]),
        scoutingDb ? scoutingDb.query('SELECT * FROM GOLD.SCOUTING_LATEST WHERE PLAYER_ID = ?', [playerId]) : [],
      ]);
      const career = { batting: batting ?? null, pitching: pitching ?? null };
      // Without scouting access the field is absent, not null: nothing about scouting is disclosed.
      return scoutingDb ? { profile, career, scouting: scoutingRows[0] ?? null } : { profile, career };
    },

    async playerSeasons(playerId: string) {
      const [batting, pitching] = await Promise.all([
        db.query('SELECT * FROM GOLD.PLAYER_SEASON_BATTING WHERE PLAYER_ID = ? ORDER BY SEASON', [playerId]),
        db.query('SELECT * FROM GOLD.PLAYER_SEASON_PITCHING WHERE PLAYER_ID = ? ORDER BY SEASON', [playerId]),
      ]);
      return { batting, pitching };
    },

    standings: (season: number) =>
      cached(`standings:${season}`, () =>
        db.query(
          `SELECT * FROM GOLD.TEAM_SEASON_SUMMARY WHERE SEASON = ?
           ORDER BY LEAGUE_ID, DIVISION_ID, DIVISION_RANK, WINS DESC`,
          [season],
        ),
      ),

    activeFranchises: () =>
      cached('franchises', () =>
        db.query('SELECT * FROM GOLD.FRANCHISES WHERE IS_ACTIVE ORDER BY FRANCHISE_NAME'),
      ),

    async franchise(franchiseId: string) {
      const [summary] = await db.query('SELECT * FROM GOLD.FRANCHISES WHERE FRANCHISE_ID = ?', [franchiseId]);
      if (!summary) return null;
      const seasons = await db.query(
        `SELECT * FROM GOLD.TEAM_SEASON_SUMMARY WHERE FRANCHISE_ID = ? ORDER BY SEASON`,
        [franchiseId],
      );
      return { summary, seasons };
    },

    async roster(teamId: string, season: number, access: Access = GENERAL_ACCESS) {
      const [team] = await db.query('SELECT * FROM GOLD.TEAM_SEASON_SUMMARY WHERE TEAM_ID = ? AND SEASON = ?', [
        teamId,
        season,
      ]);
      if (!team) return null;
      const [players, hrLeaders] = await Promise.all([
        db.query(
          `SELECT r.*, d.BATS, d.THROWS, d.MLBAM_ID
           FROM GOLD.TEAM_ROSTERS r
           LEFT JOIN GOLD.DIM_PLAYER d ON d.PLAYER_ID = r.PLAYER_ID
           WHERE r.TEAM_ID = ? AND r.SEASON = ?
           ORDER BY CASE WHEN r.PRIMARY_POSITION = 'P' THEN 1 ELSE 0 END, r.GAMES DESC`,
          [teamId, season],
        ),
        db.query(
          `SELECT l.PLAYER_ID, d.PLAYER_NAME, l.HOME_RUNS, l.HR_RANK
           FROM GOLD.TEAM_SEASON_HR_LEADERS l LEFT JOIN GOLD.DIM_PLAYER d ON d.PLAYER_ID = l.PLAYER_ID
           WHERE l.TEAM_ID = ? AND l.SEASON = ? ORDER BY l.HR_RANK, d.PLAYER_NAME`,
          [teamId, season],
        ),
      ]);
      const scoutingDb = scoutingSource(access);
      if (!scoutingDb || players.length === 0) return { team, players, hrLeaders };
      // Future-value grades come from the scouting connection, only for callers with scouting access.
      const ids = players.map((p) => String(p.playerId));
      const grades = await scoutingDb.query<{ playerId: string; futureValue: number }>(
        `SELECT PLAYER_ID, FUTURE_VALUE FROM GOLD.SCOUTING_LATEST WHERE PLAYER_ID IN (${ids.map(() => '?').join(', ')})`,
        ids,
      );
      const fv = new Map(grades.map((g) => [g.playerId, g.futureValue]));
      return { team, players: players.map((p) => ({ ...p, futureValue: fv.get(String(p.playerId)) ?? null })), hrLeaders };
    },

    battingLeaders({ season, stat, minPa, limit }: BattingLeaderParams) {
      const s = BATTING_STATS[stat];
      return cached(`bat:${season}:${stat}:${minPa}:${limit}`, () =>
        db.query(
          `SELECT b.PLAYER_ID, d.PLAYER_NAME, b.TEAMS, b.PLATE_APPEARANCES, b.HOME_RUNS, b.BATTING_AVG,
                  b.ON_BASE_PCT, b.SLUGGING_PCT, b.OPS, b.HITS, b.RBI, b.STOLEN_BASES, b.${s.column} AS VALUE
           FROM GOLD.PLAYER_SEASON_BATTING b JOIN GOLD.DIM_PLAYER d ON d.PLAYER_ID = b.PLAYER_ID
           WHERE b.SEASON = ? AND b.PLATE_APPEARANCES >= ? AND b.${s.column} IS NOT NULL
           ORDER BY b.${s.column} ${s.order}, d.PLAYER_NAME
           LIMIT ${limit}`,
          [season, s.rate ? minPa : 0],
        ),
      );
    },

    /** Batters whose metric changed most from the previous season, with the minimum PA in both seasons. */
    battingMovers({ season, stat, direction, minPa, limit }: BattingMoverParams) {
      const s = BATTING_MOVER_STATS[stat];
      const { filter, order } = moverOrder(s, direction);
      return cached(`movers:bat:${season}:${stat}:${direction}:${minPa}:${limit}`, () => notYetPublished(
        db.query(
          `SELECT c.PLAYER_ID, d.PLAYER_NAME, c.TEAMS, c.PREV_TEAMS, c.PREV_SEASON,
                  c.PLATE_APPEARANCES, c.PREV_PLATE_APPEARANCES,
                  c.PREV_${s.column} AS PREVIOUS, c.${s.column} AS CURRENT, c.${s.column}_CHANGE AS CHANGE
           FROM GOLD.PLAYER_BATTING_CHANGES c JOIN GOLD.DIM_PLAYER d ON d.PLAYER_ID = c.PLAYER_ID
           WHERE c.SEASON = ? AND c.PLATE_APPEARANCES >= ? AND c.PREV_PLATE_APPEARANCES >= ?
             AND c.${s.column}_CHANGE ${filter}
           ORDER BY c.${s.column}_CHANGE ${order}, d.PLAYER_NAME
           LIMIT ${limit}`,
          [season, minPa, minPa],
        ),
      ));
    },

    /** Pitchers whose metric changed most from the previous season, with the minimum innings in both seasons. */
    pitchingMovers({ season, stat, direction, minIp, limit }: PitchingMoverParams) {
      const s = PITCHING_MOVER_STATS[stat];
      const { filter, order } = moverOrder(s, direction);
      return cached(`movers:pit:${season}:${stat}:${direction}:${minIp}:${limit}`, () => notYetPublished(
        db.query(
          `SELECT c.PLAYER_ID, d.PLAYER_NAME, c.TEAMS, c.PREV_TEAMS, c.PREV_SEASON,
                  c.INNINGS_PITCHED, c.PREV_INNINGS_PITCHED,
                  c.PREV_${s.column} AS PREVIOUS, c.${s.column} AS CURRENT, c.${s.column}_CHANGE AS CHANGE
           FROM GOLD.PLAYER_PITCHING_CHANGES c JOIN GOLD.DIM_PLAYER d ON d.PLAYER_ID = c.PLAYER_ID
           WHERE c.SEASON = ? AND c.IP_OUTS >= ? AND c.PREV_IP_OUTS >= ?
             AND c.${s.column}_CHANGE ${filter}
           ORDER BY c.${s.column}_CHANGE ${order}, d.PLAYER_NAME
           LIMIT ${limit}`,
          [season, minIp * 3, minIp * 3],
        ),
      ));
    },

    pitchingLeaders({ season, stat, minIp, limit }: PitchingLeaderParams) {
      const s = PITCHING_STATS[stat];
      return cached(`pit:${season}:${stat}:${minIp}:${limit}`, () =>
        db.query(
          `SELECT p.PLAYER_ID, d.PLAYER_NAME, p.TEAMS, p.INNINGS_PITCHED, p.ERA, p.WHIP, p.K_PER_9, p.STRIKEOUTS,
                  p.WINS, p.SAVES, p.${s.column} AS VALUE
           FROM GOLD.PLAYER_SEASON_PITCHING p JOIN GOLD.DIM_PLAYER d ON d.PLAYER_ID = p.PLAYER_ID
           WHERE p.SEASON = ? AND p.IP_OUTS >= ? AND p.${s.column} IS NOT NULL
           ORDER BY p.${s.column} ${s.order}, d.PLAYER_NAME
           LIMIT ${limit}`,
          [season, s.rate ? minIp * 3 : 0],
        ),
      );
    },

    currentRoster: (franchiseId: string) =>
      db.query(
        `SELECT * FROM GOLD.CURRENT_ROSTERS WHERE FRANCHISE_ID = ?
         ORDER BY CASE WHEN POSITION = 'P' THEN 1 ELSE 0 END, PLAYER_NAME`,
        [franchiseId],
      ),

    async opsSummary() {
      const [freshness, runs, dataQuality, reconciliation, feeds, idExceptions] = await Promise.all([
        // Lineage per table and source; PUBLISHED_AT comes from the release history.
      db.query(
        `SELECT f.*, h.PUBLISHED_AT FROM GOLD.DATA_FRESHNESS f
         LEFT JOIN OPS.RELEASE_HISTORY h ON h.RELEASE_ID = f.RELEASE_ID
         ORDER BY f.TABLE_NAME, f.SOURCE`,
      ),
        db.query('SELECT * FROM OPS.PIPELINE_RUNS ORDER BY STARTED_AT DESC LIMIT 20'),
        db.query(
          `SELECT * FROM OPS.DQ_RESULTS
           WHERE RUN_ID = (SELECT RUN_ID FROM OPS.DQ_RESULTS ORDER BY CHECKED_AT DESC LIMIT 1)
           ORDER BY CASE STATUS WHEN 'FAIL' THEN 0 ELSE 1 END, SEVERITY, CHECK_NAME`,
        ),
        db.query(
          `SELECT TABLE_NAME, BATCH_ID, COUNT(*) AS CHECKS,
                  SUM(CASE WHEN STATUS = 'MISMATCH' THEN 1 ELSE 0 END) AS MISMATCHES, MAX(CHECKED_AT) AS CHECKED_AT
           FROM OPS.RECONCILIATION_RESULTS
           WHERE BATCH_ID = (SELECT MAX(BATCH_ID) FROM OPS.RECONCILIATION_RESULTS)
           GROUP BY TABLE_NAME, BATCH_ID ORDER BY TABLE_NAME`,
        ),
        db.query('SELECT * FROM OPS.FEED_ARRIVALS ORDER BY RECORDED_AT DESC LIMIT 10'),
        db.query(
          `SELECT EXCEPTION_REASON, COUNT(*) AS PLAYERS FROM GOLD.PLAYER_ID_EXCEPTIONS
           GROUP BY EXCEPTION_REASON ORDER BY PLAYERS DESC`,
        ),
      ]);
      return { freshness, runs, dataQuality, reconciliation, feeds, idExceptions };
    },

    idExceptions: ({ limit, offset }: { limit: number; offset: number }) =>
      db.query(
        `SELECT * FROM GOLD.PLAYER_ID_EXCEPTIONS ORDER BY EXCEPTION_REASON, NAME_LAST, NAME_FIRST
         LIMIT ${limit} OFFSET ${offset}`,
      ),
  };
}

export type Repository = ReturnType<typeof createRepository>;
