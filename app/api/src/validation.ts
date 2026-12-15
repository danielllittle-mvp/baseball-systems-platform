// Shared request validation for REST, GraphQL, and the assistant's tools.
import { z } from 'zod';
import { BATTING_MOVER_STATS, BATTING_STATS, PITCHING_MOVER_STATS, PITCHING_STATS } from './repository.js';

export const playerId = z.string().regex(/^[a-z0-9.'-]{2,12}$/i, 'invalid player id');
export const teamId = z.string().toUpperCase().pipe(z.string().regex(/^[A-Z0-9]{2,4}$/, 'invalid team id'));
export const franchiseId = teamId;
export const season = z.coerce.number().int().min(1871).max(2100);
const limit = (max: number, dflt: number) => z.coerce.number().int().min(1).max(max).default(dflt);
const offset = z.coerce.number().int().min(0).max(100_000).default(0);

export const schemas = {
  playerSearch: z.object({ q: z.string().trim().min(2).max(50), limit: limit(50, 20), offset }),
  battingLeaders: z.object({
    season,
    stat: z.enum(Object.keys(BATTING_STATS) as [keyof typeof BATTING_STATS, ...(keyof typeof BATTING_STATS)[]]).default('hr'),
    minPa: z.coerce.number().int().min(0).max(800).default(502),
    limit: limit(100, 25),
  }),
  pitchingLeaders: z.object({
    season,
    stat: z.enum(Object.keys(PITCHING_STATS) as [keyof typeof PITCHING_STATS, ...(keyof typeof PITCHING_STATS)[]]).default('era'),
    minIp: z.coerce.number().int().min(0).max(300).default(162),
    limit: limit(100, 25),
  }),
  battingMovers: z.object({
    season,
    stat: z.enum(Object.keys(BATTING_MOVER_STATS) as [keyof typeof BATTING_MOVER_STATS, ...(keyof typeof BATTING_MOVER_STATS)[]]).default('ops'),
    direction: z.enum(['improving', 'declining']).default('improving'),
    minPa: z.coerce.number().int().min(0).max(800).default(300),
    limit: limit(100, 25),
  }),
  pitchingMovers: z.object({
    season,
    stat: z.enum(Object.keys(PITCHING_MOVER_STATS) as [keyof typeof PITCHING_MOVER_STATS, ...(keyof typeof PITCHING_MOVER_STATS)[]]).default('era'),
    direction: z.enum(['improving', 'declining']).default('improving'),
    minIp: z.coerce.number().int().min(0).max(300).default(50),
    limit: limit(100, 25),
  }),
  page: z.object({ limit: limit(500, 100), offset }),
  assistant: z.object({ question: z.string().trim().min(3).max(500) }),
};

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: string[],
  ) {
    super(message);
  }
}

export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new HttpError(400, 'Invalid request', result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  return result.data;
}
