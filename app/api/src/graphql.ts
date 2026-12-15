// GraphQL endpoint over the same repository as REST.  Nested fields resolve through
// per-request DataLoaders, so a roster of 40 players costs one batched player query,
// not 40 (the classic N+1 problem).  Season lines load the same way (SR-003): a 50-player
// watchlist with batting and pitching seasons is three queries (players, batting, pitching).
//
// Not yet batched: careerBatting, careerPitching and scouting still read per player, so a
// list query should not request them for many players at once.
import DataLoader from 'dataloader';
import type { Request } from 'express';
import { GraphQLError } from 'graphql';
import { createSchema, createYoga } from 'graphql-yoga';
import type { AuditLog } from './audit.js';
import { hasRole, type User } from './auth.js';
import { DataUnavailableError, type Row } from './db/types.js';
import type { Repository } from './repository.js';
import { franchiseId, parse, playerId, schemas, season, teamId } from './validation.js';

const typeDefs = /* GraphQL */ `
  type Query {
    seasons: [Int!]!
    player(id: ID!): Player
    searchPlayers(q: String!, limit: Int = 20, offset: Int = 0): PlayerSearch!
    standings(season: Int!): [TeamSeason!]!
    franchises: [Franchise!]!
    franchise(id: ID!): Franchise
    teamSeason(teamId: ID!, season: Int!): TeamSeason
    battingLeaders(season: Int!, stat: String = "hr", minPa: Int = 502, limit: Int = 25): [Leader!]!
    pitchingLeaders(season: Int!, stat: String = "era", minIp: Int = 162, limit: Int = 25): [Leader!]!
  }

  type PlayerSearch { total: Int!, players: [Player!]! }

  """A player with identifiers reconciled across providers."""
  type Player {
    id: ID!
    name: String!
    primaryPosition: String
    bats: String
    throws: String
    birthDate: String
    debutDate: String
    lastSeason: Int
    "Team of the player's most recent playing stint (a traded player's last team is the one he finished with)."
    lastTeamId: String
    "Team he appeared for most in his last season."
    primaryTeamId: String
    "Current roster membership (MLB Stats API rosters); null when not on a current roster."
    currentTeamId: String
    "Date of the roster that currentTeamId comes from."
    rosterAsOfDate: String
    ids: PlayerIds!
    careerBatting: CareerBatting
    careerPitching: CareerPitching
    battingSeasons: [BattingSeason!]!
    pitchingSeasons: [PitchingSeason!]!
    scouting: ScoutingReport
  }

  type PlayerIds { club: ID!, mlbam: Int, fangraphs: Int, bbref: String, retro: String, matchMethod: String! }

  # Nullability follows what the data guarantees (SR-004).  The pipeline enforces only keys
  # (player, season, team, stint), and statistics the source did not record stay null, as they
  # do in many early seasons.  Only the season, the teams played for and the count of seasons
  # are therefore non-null; every statistic may be null, and null means "not recorded", not zero.

  "Career batting totals.  A statistic is null when no season recorded it."
  type CareerBatting { seasons: Int!, games: Int, hits: Int, homeRuns: Int, rbi: Int, battingAvg: Float, sluggingPct: Float }
  "Career pitching totals.  A statistic is null when no season recorded it."
  type CareerPitching {
    seasons: Int!, wins: Int, losses: Int, saves: Int,
    "Outs recorded (exact); use for arithmetic."
    ipOuts: Int,
    "Baseball notation for display: the digit after the point counts outs (6.1 = 19 outs)."
    inningsPitched: Float,
    strikeouts: Int, era: Float, whip: Float
  }

  "One batting season, stints combined.  A statistic is null when the source did not record it."
  type BattingSeason {
    season: Int!, teams: String!, plateAppearances: Int, hits: Int, homeRuns: Int, rbi: Int,
    battingAvg: Float, onBasePct: Float, sluggingPct: Float, ops: Float
  }
  "One pitching season, stints combined.  A statistic is null when the source did not record it."
  type PitchingSeason {
    season: Int!, teams: String!, wins: Int, losses: Int, saves: Int,
    "Outs recorded (exact); use for arithmetic."
    ipOuts: Int,
    "Baseball notation for display: the digit after the point counts outs (6.1 = 19 outs)."
    inningsPitched: Float,
    strikeouts: Int, era: Float, whip: Float, kPer9: Float
  }

  """Synthetic demonstration data on the 20-80 scouting scale."""
  type ScoutingReport { reportDate: String!, role: String!, futureValue: Int!, hitGrade: Int, powerGrade: Int, armGrade: Int, isSynthetic: Boolean! }

  type Franchise {
    id: ID!, name: String!, mlbTeamId: Int, firstSeason: Int!, lastSeason: Int!, worldSeriesTitles: Int!, pennants: Int!
    seasons: [TeamSeason!]!
  }

  type TeamSeason {
    season: Int!, teamId: ID!, franchiseId: ID!, teamName: String!, leagueId: String!, divisionId: String,
    wins: Int!, losses: Int!, winPct: Float!, runDifferential: Int!, pythagWins: Float!
    roster: [RosterEntry!]!
  }

  "A player on a team-season roster.  games counts all games played; battingGames, pitchingGames and pitchingGamesStarted are counted within their own domain, independently of position, so a two-way player has both."
  type RosterEntry { player: Player!, primaryPosition: String, games: Int, battingGames: Int, pitchingGames: Int, pitchingGamesStarted: Int, homeRuns: Int, era: Float }

  type Leader { player: Player!, teams: String!, value: Float! }
`;

interface Ctx {
  players: DataLoader<string, Row | null>;
  battingSeasons: DataLoader<string, Row[]>;
  pitchingSeasons: DataLoader<string, Row[]>;
  user: User | undefined;
}

const player = (r: Row) => ({ ...r, id: r.playerId, name: r.playerName });

export function createGraphQL(repo: Repository, audit: AuditLog) {
  const seasonLoader = (kind: 'batting' | 'pitching') =>
    new DataLoader<string, Row[]>(async (ids) => {
      const byPlayer = await repo.seasonsByPlayers(kind, ids);
      return ids.map((id) => byPlayer.get(id) ?? []);
    });

  const resolvers = {
    Query: {
      seasons: () => repo.seasons(),
      player: async (_: unknown, a: { id: string }, ctx: Ctx) => {
        const row = await ctx.players.load(parse(playerId, a.id));
        return row ? player(row) : null;
      },
      searchPlayers: async (_: unknown, a: unknown) => {
        const result = await repo.searchPlayers(parse(schemas.playerSearch, a));
        return { total: result.total, players: result.rows.map(player) };
      },
      standings: (_: unknown, a: { season: number }) => repo.standings(parse(season, a.season)),
      franchises: async () => (await repo.activeFranchises()).map((f) => ({ ...f, id: f.franchiseId, name: f.franchiseName })),
      franchise: async (_: unknown, a: { id: string }) => {
        const f = await repo.franchise(parse(franchiseId, a.id));
        return f ? { ...f.summary, id: f.summary.franchiseId, name: f.summary.franchiseName, seasonRows: f.seasons } : null;
      },
      teamSeason: async (_: unknown, a: { teamId: string; season: number }) => {
        const rows = await repo.standings(parse(season, a.season));
        return rows.find((t) => t.teamId === parse(teamId, a.teamId)) ?? null;
      },
      battingLeaders: (_: unknown, a: unknown) => repo.battingLeaders(parse(schemas.battingLeaders, a)),
      pitchingLeaders: (_: unknown, a: unknown) => repo.pitchingLeaders(parse(schemas.pitchingLeaders, a)),
    },
    Player: {
      ids: (p: Row) => ({
        club: p.playerId, mlbam: p.mlbamId, fangraphs: p.fangraphsId, bbref: p.bbrefId, retro: p.retroId,
        matchMethod: p.idMatchMethod,
      }),
      careerBatting: async (p: Row) => (await repo.player(String(p.playerId)))?.career.batting ?? null,
      careerPitching: async (p: Row) => (await repo.player(String(p.playerId)))?.career.pitching ?? null,
      battingSeasons: (p: Row, _: unknown, ctx: Ctx) => ctx.battingSeasons.load(String(p.playerId)),
      pitchingSeasons: (p: Row, _: unknown, ctx: Ctx) => ctx.pitchingSeasons.load(String(p.playerId)),
      // Scouting needs the scouting role; without it the field is an authorization error.
      scouting: async (p: Row, _: unknown, ctx: Ctx) => {
        const id = String(p.playerId);
        if (!hasRole(ctx.user, 'scouting')) {
          audit({ event: 'access_denied', user: ctx.user?.id ?? null, required: 'scouting', path: `graphql Player.scouting ${id}` });
          throw new GraphQLError('This field requires the scouting role.', { extensions: { code: 'FORBIDDEN' } });
        }
        audit({ event: 'scouting_read', user: ctx.user?.id ?? null, via: 'graphql', playerId: id });
        const detail = await repo.player(id, { scouting: true });
        return detail && 'scouting' in detail ? detail.scouting : null;
      },
    },
    Franchise: {
      seasons: async (f: Row) => (f.seasonRows as Row[] | undefined) ?? (await repo.franchise(String(f.id)))?.seasons ?? [],
    },
    TeamSeason: {
      roster: async (t: Row) => (await repo.roster(String(t.teamId), Number(t.season)))?.players ?? [],
    },
    RosterEntry: {
      player: async (r: Row, _: unknown, ctx: Ctx) => player((await ctx.players.load(String(r.playerId))) ?? r),
    },
    Leader: {
      player: async (r: Row, _: unknown, ctx: Ctx) => player((await ctx.players.load(String(r.playerId))) ?? r),
    },
  };

  return createYoga<object, Ctx>({
    schema: createSchema({ typeDefs, resolvers }),
    graphqlEndpoint: '/api/graphql',
    landingPage: false,
    // Unexpected errors are masked; an unavailable warehouse is reported as such.  A masked error
    // keeps its path (the field of the client's own query that failed, such as p1.battingSeasons),
    // so a client can keep the rest of a partial result; the path reveals nothing the client did
    // not send.
    maskedErrors: {
      maskError: (error, message) => {
        const original = (error as { originalError?: unknown }).originalError;
        const path = error instanceof GraphQLError ? error.path : undefined;
        if (original instanceof DataUnavailableError) {
          return new GraphQLError(original.message, { path, extensions: { code: 'SERVICE_UNAVAILABLE' } });
        }
        // Deliberate errors (validation, authorization) are GraphQLErrors, raw or as the original.
        if (error instanceof GraphQLError && (!original || original instanceof GraphQLError)) return error;
        return new GraphQLError(message, { path });
      },
    },
    // Express mounts Yoga as middleware, so the server context carries the Express request.
    context: (initial) => ({
      user: (initial as unknown as { req?: Request }).req?.user,
      players: new DataLoader<string, Row | null>(async (ids) => {
        const rows = await repo.playersByIds(ids);
        const byId = new Map(rows.map((r) => [String(r.playerId), r]));
        return ids.map((id) => byId.get(id) ?? null);
      }),
      battingSeasons: seasonLoader('batting'),
      pitchingSeasons: seasonLoader('pitching'),
    }),
  });
}
