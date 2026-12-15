// Typed client for the baseball-ops API.  Field names mirror the GOLD tables in camelCase.

export interface PlayerSummary {
  playerId: string;
  playerName: string;
  primaryPosition: string | null;
  bats: string | null;
  throws: string | null;
  debutDate: string | null;
  lastSeason: number | null;
  /** Team of the most recent playing stint (a traded player's last team is the one he finished with). */
  lastTeamId: string | null;
  lastFranchiseId: string | null;
  /** Team he appeared for most in his last season. */
  primaryTeamId?: string | null;
  /** Current roster membership, from the MLB Stats API rosters, as of rosterAsOfDate. */
  currentTeamId?: string | null;
  rosterAsOfDate?: string | null;
  mlbamId: number | null;
}

export interface PlayerProfile extends PlayerSummary {
  nameGiven: string | null;
  birthDate: string | null;
  birthCity: string | null;
  birthState: string | null;
  birthCountry: string | null;
  heightIn: number | null;
  weightLb: number | null;
  finalGameDate: string | null;
  fangraphsId: number | null;
  bbrefId: string | null;
  retroId: string | null;
  idMatchMethod: string;
  idBirthYearAgrees: boolean | null;
}

// Statistics are null when the source did not record them (SR-004): the pipeline guarantees
// only keys such as the season and the teams played for, so every statistic below may be null,
// and null means "not recorded", never zero.

export interface CareerBatting {
  firstSeason: number; lastSeason: number; seasons: number; games: number | null; plateAppearances: number | null;
  hits: number | null; homeRuns: number | null; rbi: number | null; stolenBases: number | null;
  battingAvg: number | null; sluggingPct: number | null;
}

export interface CareerPitching {
  firstSeason: number; lastSeason: number; seasons: number; wins: number | null; losses: number | null; saves: number | null;
  /** Outs recorded (exact).  inningsPitched is baseball notation for display, e.g. 6.1 = 19 outs. */
  ipOuts: number | null; inningsPitched: number | null; strikeouts: number | null; era: number | null; whip: number | null;
}

export interface ScoutingReport {
  reportDate: string; reportType: string; scoutId: string; role: 'P' | 'POS';
  hitGrade: number | null; powerGrade: number | null; runGrade: number | null; fieldGrade: number | null;
  armGrade: number | null; fastballGrade: number | null; commandGrade: number | null; futureValue: number;
  reportsOnFile: number; isSynthetic: boolean;
}

export interface PlayerDetail {
  profile: PlayerProfile;
  career: { batting: CareerBatting | null; pitching: CareerPitching | null };
  /** Present only for users with the scouting role; absent otherwise. */
  scouting?: ScoutingReport | null;
}

export interface BattingSeason {
  season: number; teams: string; plateAppearances: number | null; atBats: number | null; hits: number | null;
  doubles: number | null; triples: number | null; homeRuns: number | null; rbi: number | null;
  stolenBases: number | null; walks: number | null; strikeouts: number | null;
  battingAvg: number | null; onBasePct: number | null; sluggingPct: number | null; ops: number | null;
}

export interface PitchingSeason {
  season: number; teams: string; wins: number | null; losses: number | null; games: number | null;
  gamesStarted: number | null; saves: number | null; ipOuts: number | null; inningsPitched: number | null;
  strikeouts: number | null; walks: number | null; era: number | null; whip: number | null; kPer9: number | null;
  /** Null for early seasons, when batters faced were not recorded. */
  battersFaced?: number | null;
}

/** What the player comparison shows about each player (read through GraphQL). */
export interface ComparisonProfile {
  id: string; name: string; primaryPosition: string | null; bats: string | null; throws: string | null;
  birthDate: string | null;
}

export interface TeamSeason {
  season: number; teamId: string; franchiseId: string; franchiseName: string | null; mlbTeamId: number | null;
  teamName: string; leagueId: string; divisionId: string | null; divisionRank: number | null; parkName: string | null;
  wins: number; losses: number; winPct: number; runsScored: number; runsAllowed: number; runDifferential: number;
  pythagWins: number; attendance: number | null; wonDivision: boolean; wonWildCard: boolean; wonPennant: boolean;
  wonWorldSeries: boolean;
}

export interface Franchise {
  summary: { franchiseId: string; franchiseName: string; firstSeason: number; lastSeason: number;
    worldSeriesTitles: number; pennants: number; mlbTeamId: number | null };
  seasons: TeamSeason[];
}

export interface RosterPlayer {
  playerId: string; playerName: string; primaryPosition: string | null; games: number | null; gamesStarted: number | null;
  /**
   * games and gamesStarted are overall appearances at any position.  Batting games, pitching
   * games and pitching starts are counted within their own domain (SR-001, SR-002).
   */
  battingGames: number | null; pitchingGames: number | null; pitchingGamesStarted: number | null;
  atBats: number | null; hits: number | null; homeRuns: number | null; rbi: number | null; battingAvg: number | null;
  ipOuts: number | null; inningsPitched: number | null; era: number | null; pitchingStrikeouts: number | null; saves: number | null;
  bats: string | null; throws: string | null; mlbamId: number | null;
  /** Present only for users with the scouting role. */
  futureValue?: number | null;
}

export interface Roster {
  team: TeamSeason;
  players: RosterPlayer[];
  hrLeaders: { playerId: string; playerName: string; homeRuns: number; hrRank: number }[];
}

export interface LeaderRow {
  playerId: string; playerName: string; teams: string; value: number; [stat: string]: string | number | null;
}

export interface Leaders { season: number; stat: string; label: string; rows: LeaderRow[] }

/** One player's season-over-season change (performance movers). */
export interface MoverRow {
  playerId: string; playerName: string; teams: string; prevTeams: string; prevSeason: number;
  /** Batting: plate appearances in each season. */
  plateAppearances?: number; prevPlateAppearances?: number;
  /** Pitching: innings in baseball notation in each season. */
  inningsPitched?: number; prevInningsPitched?: number;
  previous: number; current: number; change: number;
}

export interface Movers {
  season: number; previousSeason: number; stat: string; label: string; direction: 'improving' | 'declining';
  better: 'higher' | 'lower'; rows: MoverRow[];
}

export interface OpsSummary {
  /** Lineage: one row per GOLD table and source.  A table republished without being rebuilt
   *  keeps its source batch and dates; releaseId and publishedAt say when it was republished. */
  freshness: { tableName: string; source: string; lineage?: 'DIRECT' | 'UPSTREAM'; via?: string | null;
    sourceBatchId: string | null; sourceEffectiveDateMin?: string | null; sourceEffectiveDate: string | null;
    sourceExtractedAt: string | null; expectedInputs?: number | null; receivedInputs?: number | null;
    completionStatus?: 'COMPLETE' | 'PARTIAL' | null; transformedAt: string | null; rowCount: number;
    releaseId: string; publishedAt: string | null }[];
  runs: { runId: string; pipeline: string; batchId: string | null; triggeredBy: string; startedAt: string;
    finishedAt: string | null; status: string; message: string | null }[];
  dataQuality: { checkName: string; layer: string; tableName: string; severity: 'ERROR' | 'WARN';
    failingRows: number; threshold: number; status: 'PASS' | 'FAIL'; description: string }[];
  reconciliation: { tableName: string; batchId: string; checks: number; mismatches: number; checkedAt: string }[];
  feeds: { feed: string; feedDate: string; rowCount: number | null; status: string; message: string }[];
  idExceptions: { exceptionReason: string; players: number }[];
}

export class ApiError extends Error {
  /** A machine-readable reason, when the API gives one (e.g. `not_published`). */
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

/** Fired when responses start coming from a newer GOLD release; pages reload their data. */
export const RELEASE_EVENT = 'gold-release-changed';
let seenRelease: string | null = null;

/** Every API response names the GOLD release it was served from (X-Gold-Release). */
export function noteRelease(res: Response) {
  const release = res.headers.get('X-Gold-Release');
  if (!release || release === 'unknown') return;
  const changed = seenRelease !== null && release !== seenRelease;
  seenRelease = release;
  if (changed) window.dispatchEvent(new Event(RELEASE_EVENT));
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api${path}`, { signal });
  noteRelease(res);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? res.statusText, typeof body.code === 'string' ? body.code : undefined);
  }
  return res.json() as Promise<T>;
}

async function graphql<T>(query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const res = await fetch('/api/graphql', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }), signal,
  });
  noteRelease(res);
  const body = await res.json().catch(() => ({}));
  // GraphQL reports failures in the body, usually with status 200.
  const message = body.errors?.[0]?.message ?? (res.ok ? null : body.error ?? res.statusText);
  if (message !== null) throw new ApiError(res.status, message);
  return body.data as T;
}

/**
 * A GraphQL query whose top-level fields may fail independently (a list of players, one field
 * each).  Returns the data with the top-level fields that failed, instead of failing the whole
 * query; throws only when nothing came back.
 */
async function graphqlPartial<T>(query: string, variables: Record<string, unknown>, signal?: AbortSignal):
  Promise<{ data: T; failed: Set<string> }> {
  const res = await fetch('/api/graphql', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }), signal,
  });
  noteRelease(res);
  const body = await res.json().catch(() => ({}));
  const errors = (body.errors ?? []) as { message?: string; path?: (string | number)[] }[];
  if (!res.ok || !body.data) throw new ApiError(res.status, errors[0]?.message ?? body.error ?? res.statusText);
  // An error without a path cannot be traced to one field; report every empty field as failed
  // rather than mistake a failure for an absent value.
  const failed = new Set(errors.map((e) => String(e.path?.[0] ?? '')));
  if (failed.has('')) for (const [key, value] of Object.entries(body.data)) if (value === null) failed.add(key);
  failed.delete('');
  return { data: body.data as T, failed };
}

export interface FranchiseSummary {
  franchiseId: string; franchiseName: string; clubAbbrev: string | null; mlbTeamId: number | null;
  firstSeason: number; lastSeason: number; worldSeriesTitles: number; pennants: number;
}

export type Role = 'viewer' | 'scouting' | 'ops' | 'assistant';

export interface AppConfig {
  homeFranchiseId: string | null;
  assistantEnabled: boolean;
  release: string | null;
  user: { name: string | null; roles: Role[] };
}

/** Whether the signed-in user holds a role (the API enforces it either way; the UI only hides). */
export const can = (config: AppConfig | null, role: Role) => Boolean(config?.user.roles.includes(role));

export interface WatchlistPlayer {
  id: string; name: string; primaryPosition: string | null; lastTeamId: string | null; lastSeason: number | null;
  battingSeasons: {
    season: number; teams: string; plateAppearances: number | null; homeRuns: number | null; battingAvg: number | null;
    onBasePct: number | null; sluggingPct: number | null; ops: number | null;
  }[];
  pitchingSeasons: {
    season: number; teams: string; ipOuts: number | null; era: number | null; whip: number | null;
    strikeouts: number | null; kPer9: number | null;
  }[];
}

export interface WatchlistResult {
  players: (WatchlistPlayer | null)[];
  /** True where the player could not be loaded (as opposed to no longer being published). */
  unavailable: boolean[];
}

export interface AssistantAnswer { answer: string; toolCalls: { name: string; input: unknown; ok: boolean }[] }

export const api = {
  config: (s?: AbortSignal) => get<AppConfig>('/config', s),
  franchises: (s?: AbortSignal) => get<FranchiseSummary[]>('/franchises', s),
  ask: async (question: string): Promise<AssistantAnswer> => {
    const res = await fetch('/api/assistant', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }),
    });
    noteRelease(res);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, body.error ?? res.statusText);
    return body as AssistantAnswer;
  },
  seasons: (s?: AbortSignal) => get<number[]>('/seasons', s),
  searchPlayers: (q: string, offset = 0, s?: AbortSignal) =>
    get<{ rows: PlayerSummary[]; total: number; limit: number; offset: number }>(
      `/players?q=${encodeURIComponent(q)}&limit=20&offset=${offset}`, s),
  player: (id: string, s?: AbortSignal) => get<PlayerDetail>(`/players/${encodeURIComponent(id)}`, s),
  playerSeasons: (id: string, s?: AbortSignal) =>
    get<{ batting: BattingSeason[]; pitching: PitchingSeason[] }>(`/players/${encodeURIComponent(id)}/seasons`, s),
  /** Two profiles in one request.  GraphQL returns only the fields asked for, so comparing players
   *  never reads (or audits a read of) the scouting report that the REST profile includes. */
  comparisonProfiles: (a: string, b: string, s?: AbortSignal) =>
    graphql<{ a: ComparisonProfile | null; b: ComparisonProfile | null }>(
      `query Compare($a: ID!, $b: ID!) { a: player(id: $a) { ...Side } b: player(id: $b) { ...Side } }
       fragment Side on Player { id name primaryPosition bats throws birthDate }`, { a, b }, s),
  /** The watchlist's players in one request, with only the fields the list shows (never scouting). */
  /**
   * The watchlist's players in list order, in one query.  A player that could not be loaded is
   * marked unavailable, and the others are still returned; null means the player is no longer
   * in the published data.
   */
  watchlistPlayers: async (ids: string[], s?: AbortSignal): Promise<WatchlistResult> => {
    if (ids.length === 0) return { players: [], unavailable: [] };
    const params = ids.map((_, i) => `$p${i}: ID!`).join(', ');
    const fields = ids.map((_, i) => `p${i}: player(id: $p${i}) { ...W }`).join(' ');
    const { data, failed } = await graphqlPartial<Record<string, WatchlistPlayer | null>>(
      `query Watchlist(${params}) { ${fields} }
       fragment W on Player { id name primaryPosition lastTeamId lastSeason
         battingSeasons { season teams plateAppearances homeRuns battingAvg onBasePct sluggingPct ops }
         pitchingSeasons { season teams ipOuts era whip strikeouts kPer9 } }`,
      Object.fromEntries(ids.map((id, i) => [`p${i}`, id])), s);
    const unavailable = ids.map((_, i) => failed.has(`p${i}`));
    if (unavailable.length > 0 && unavailable.every(Boolean)) throw new ApiError(200, 'The watchlist could not be loaded.');
    return { players: ids.map((_, i) => (failed.has(`p${i}`) ? null : data[`p${i}`] ?? null)), unavailable };
  },
  standings: (season: number, s?: AbortSignal) => get<TeamSeason[]>(`/standings/${season}`, s),
  franchise: (id: string, s?: AbortSignal) => get<Franchise>(`/franchises/${id}`, s),
  roster: (teamId: string, season: number, s?: AbortSignal) => get<Roster>(`/teams/${teamId}/${season}/roster`, s),
  battingLeaders: (season: number, stat: string, minPa: number, s?: AbortSignal) =>
    get<Leaders>(`/leaders/batting?season=${season}&stat=${stat}&minPa=${minPa}`, s),
  battingMovers: (season: number, stat: string, direction: string, minPa: number, s?: AbortSignal) =>
    get<Movers>(`/movers/batting?season=${season}&stat=${stat}&direction=${direction}&minPa=${minPa}`, s),
  pitchingMovers: (season: number, stat: string, direction: string, minIp: number, s?: AbortSignal) =>
    get<Movers>(`/movers/pitching?season=${season}&stat=${stat}&direction=${direction}&minIp=${minIp}`, s),
  pitchingLeaders: (season: number, stat: string, minIp: number, s?: AbortSignal) =>
    get<Leaders>(`/leaders/pitching?season=${season}&stat=${stat}&minIp=${minIp}`, s),
  opsSummary: (s?: AbortSignal) => get<OpsSummary>('/ops/summary', s),
};
