// Tools the AI assistant may call.  Each one wraps an existing, validated repository
// query: the model never writes SQL and can only read published GOLD data.
import { z } from 'zod';
import type { Role } from '../auth.js';
import type { Access, Repository } from '../repository.js';
import { franchiseId, playerId, schemas, season, teamId } from '../validation.js';

export interface ToolDef {
  name: string;
  description: string;
  input: z.ZodObject<z.ZodRawShape>;
  /** A role the user must hold for the model to be offered this tool at all. */
  requires?: Role;
  run: (repo: Repository, input: Record<string, unknown>, access: Access) => Promise<unknown>;
}

const MAX_ROWS = 40; // keep tool results small: cheaper, faster, and easier for the model to read

const trim = (rows: unknown[]) => rows.slice(0, MAX_ROWS);

export const TOOLS: ToolDef[] = [
  {
    name: 'search_players',
    description: 'Find players by name. Returns player ids needed by the other player tools.',
    input: z.object({ q: z.string().min(2).max(50) }),
    run: async (repo, i) => (await repo.searchPlayers({ q: String(i.q), limit: 10, offset: 0 })).rows,
  },
  {
    name: 'get_player',
    description:
      'Profile, cross-provider ids, and career totals for a player id; includes the latest (synthetic) scouting report only for users with scouting access.',
    input: z.object({ player_id: playerId }),
    run: (repo, i, access) => repo.player(String(i.player_id), access),
  },
  {
    name: 'get_player_seasons',
    description: 'Season-by-season batting and pitching lines for a player id.',
    input: z.object({ player_id: playerId }),
    run: async (repo, i) => {
      const s = await repo.playerSeasons(String(i.player_id));
      return { batting: trim(s.batting), pitching: trim(s.pitching) };
    },
  },
  {
    name: 'get_standings',
    description: 'All team records for a season: wins, losses, run differential, Pythagorean wins, postseason results.',
    input: z.object({ season }),
    run: async (repo, i) => trim(await repo.standings(Number(i.season))),
  },
  {
    name: 'list_franchises',
    description: 'Active franchises with franchise ids, names, titles, and first/last seasons.',
    input: z.object({}),
    run: (repo) => repo.activeFranchises(),
  },
  {
    name: 'get_franchise_history',
    description: 'Season-by-season results for one franchise id.',
    input: z.object({ franchise_id: franchiseId }),
    run: async (repo, i) => {
      const f = await repo.franchise(String(i.franchise_id));
      return f ? { summary: f.summary, seasons: f.seasons.slice(-MAX_ROWS) } : null;
    },
  },
  {
    name: 'get_team_roster',
    description: 'Roster with primary positions and stat lines for a team id in a season (team ids come from standings).',
    input: z.object({ team_id: teamId, season }),
    run: (repo, i, access) => repo.roster(String(i.team_id), Number(i.season), access),
  },
  {
    name: 'get_batting_leaders',
    description: 'Batting leaders for a season. stat: hr, avg, obp, slg, ops, hits, rbi, sb. Rate stats use min_pa.',
    input: z.object({ season, stat: schemas.battingLeaders.shape.stat, min_pa: z.number().int().min(0).max(800).default(502) }),
    run: (repo, i) =>
      repo.battingLeaders(schemas.battingLeaders.parse({ season: i.season, stat: i.stat, minPa: i.min_pa, limit: 15 })),
  },
  {
    name: 'get_pitching_leaders',
    description: 'Pitching leaders for a season. stat: era, whip, k9, so, wins, saves. Rate stats use min_ip.',
    input: z.object({ season, stat: schemas.pitchingLeaders.shape.stat, min_ip: z.number().int().min(0).max(300).default(162) }),
    run: (repo, i) =>
      repo.pitchingLeaders(schemas.pitchingLeaders.parse({ season: i.season, stat: i.stat, minIp: i.min_ip, limit: 15 })),
  },
  {
    name: 'get_data_health',
    description: 'Pipeline runs, data quality results, reconciliation, feed arrivals, and data freshness.',
    input: z.object({}),
    requires: 'ops',
    run: (repo) => repo.opsSummary(),
  },
];

/** The tools a user may use: tools that need a role the user lacks are never offered to the model. */
export function toolsFor(roles: ReadonlySet<Role>): ToolDef[] {
  return TOOLS.filter((t) => !t.requires || roles.has(t.requires));
}

/** JSON Schema for each tool, in the shape the Messages API expects. */
export function toolSchemas(tools: ToolDef[] = TOOLS) {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: z.toJSONSchema(t.input, { io: 'input' }) as { type: 'object'; [k: string]: unknown },
  }));
}
