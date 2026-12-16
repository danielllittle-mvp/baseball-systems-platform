import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { askAssistant } from './assistant/assistant.js';
import { toolsFor } from './assistant/tools.js';
import { createAuditLog, type AuditLog } from './audit.js';
import { authenticate, hasRole, requireRole, type AuthConfig, type TokenVerifier } from './auth.js';
import type { Cache } from './cache.js';
import { DataUnavailableError, NotPublishedError, type DataSource } from './db/types.js';
import { createGraphQL } from './graphql.js';
import { createReleaseWatcher, releaseAwareSource, ReleaseChangedError, ReleaseUnverifiedError, withinOneRelease } from './release.js';
import { BATTING_MOVER_STATS, BATTING_STATS, PITCHING_MOVER_STATS, PITCHING_STATS, createRepository } from './repository.js';
import { HttpError, franchiseId, parse, playerId, schemas, season, teamId } from './validation.js';

type Handler = (req: Request, res: Response) => Promise<void> | void;
const route = (fn: Handler) => (req: Request, res: Response, next: NextFunction) =>
  Promise.resolve(fn(req, res)).catch(next);
const notFound = (what: string) => new HttpError(404, `${what} not found`);

export interface AppOptions {
  db: DataSource;
  cache: Cache;
  corsOrigins?: string[];
  homeFranchiseId?: string | null;
  /** Anthropic client; when absent the assistant endpoint reports that it is disabled. */
  assistant?: { client: Parameters<typeof askAssistant>[0]; model: string } | null;
  logger?: Pick<Console, 'info' | 'error'> | Record<string, never>;
  /** Longest time a response served entirely from cache can lag a new release (default 10 seconds). */
  releaseCheckMs?: number;
  /** Authentication: OIDC token verification in production; mode 'none' only for local use. */
  auth: { config: AuthConfig; verify?: TokenVerifier | null };
  /** Connection with the Snowflake scouting role; used only for users with the scouting role. */
  scoutingDb?: DataSource | null;
  /** Audit sink; defaults to JSON lines through the logger. */
  audit?: AuditLog;
  /** Clock for release checks (tests). */
  now?: () => number;
}

export function createApp({
  db,
  cache,
  corsOrigins = [],
  homeFranchiseId = null,
  assistant = null,
  logger = console,
  releaseCheckMs = 10_000,
  auth,
  scoutingDb = null,
  audit: auditOption,
  now = Date.now,
}: AppOptions) {
  const log = logger as Partial<Pick<Console, 'info' | 'error'>>;
  const audit = auditOption ?? createAuditLog((line) => log.info?.(line));
  const access = (req: Request) => ({ scouting: hasRole(req.user, 'scouting') && scoutingDb !== null });
  const release = createReleaseWatcher({
    db,
    cache,
    intervalMs: releaseCheckMs,
    now,
    onError: (err) => log.error?.(JSON.stringify({ msg: 'release check failed', error: String(err) })),
  });
  // Every query that reaches Snowflake first confirms the live release; cache keys carry it.
  const repo = createRepository(
    releaseAwareSource(db, release),
    cache,
    scoutingDb ? releaseAwareSource(scoutingDb, release) : null,
    () => release.current(),
  );
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false })); // API only; the web app sets its own CSP
  app.use(cors({ origin: corsOrigins, exposedHeaders: ['X-Gold-Release'] }));
  app.use(express.json({ limit: '10kb' }));
  app.use('/api', rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
  app.use((req, res, next) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      log.info?.(JSON.stringify({ method: req.method, path: req.originalUrl, status: res.statusCode, ms, user: req.user?.id ?? null }));
    });
    next();
  });

  // Liveness only: no data, no release id, no configuration details, and no authentication.
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Everything else requires an authenticated user with at least the viewer role.
  app.use('/api', authenticate(auth.config, auth.verify ?? null, audit), requireRole('viewer', audit));

  // Before serving data, make sure cached responses belong to the live GOLD release, and
  // label every response with the release it was served from, so clients can tell when a
  // page holds data from two releases and reload it.
  app.use('/api', (_req, res, next) => {
    release.refresh().then(() => {
      // A multi-query response records the release it was verified against (oneRelease).
      const label = () => res.setHeader('X-Gold-Release', res.locals.release ?? release.current() ?? 'unknown');
      label();
      const json = res.json.bind(res);
      res.json = (body) => {
        label(); // the release may have been confirmed again while this request queried the database
        return json(body);
      };
      next();
    }, next);
  });

  // Runtime configuration for the web app: the default club, features, the live release,
  // and the signed-in user's roles (the web app hides what the user cannot open).
  app.get('/api/config', route(async (req, res) => {
    const franchises = await repo.activeFranchises();
    const valid = franchises.some((f) => f.franchiseId === homeFranchiseId);
    res.json({
      homeFranchiseId: valid ? homeFranchiseId : null,
      assistantEnabled: Boolean(assistant),
      release: release.current(),
      user: { name: req.user?.name ?? null, roles: [...(req.user?.roles ?? [])] },
    });
  }));

  app.get('/api/seasons', route(async (_req, res) => { res.json(await repo.seasons()); }));
  app.get('/api/franchises', route(async (_req, res) => { res.json(await repo.activeFranchises()); }));

  app.get('/api/players', route(async (req, res) => {
    res.json(await repo.searchPlayers(parse(schemas.playerSearch, req.query)));
  }));

  /** Answer a multi-query read from a single GOLD release, and label the response with it. */
  const oneRelease = async <T>(res: Response, read: () => Promise<T>): Promise<T> => {
    const { value, release: verified } = await withinOneRelease(release, read);
    res.locals.release = verified;
    return value;
  };

  app.get('/api/players/:playerId', route(async (req, res) => {
    const id = parse(playerId, req.params.playerId);
    const player = await oneRelease(res, () => repo.player(id, access(req)));
    if (!player) throw notFound('Player');
    if ('scouting' in player) audit({ event: 'scouting_read', user: req.user?.id ?? null, via: 'rest', playerId: id });
    res.json(player);
  }));

  app.get('/api/players/:playerId/seasons', route(async (req, res) => {
    const id = parse(playerId, req.params.playerId);
    res.json(await oneRelease(res, () => repo.playerSeasons(id)));
  }));

  app.get('/api/standings/:season', route(async (req, res) => {
    res.json(await repo.standings(parse(season, req.params.season)));
  }));

  app.get('/api/franchises/:franchiseId', route(async (req, res) => {
    const id = parse(franchiseId, req.params.franchiseId);
    const franchise = await oneRelease(res, () => repo.franchise(id));
    if (!franchise) throw notFound('Franchise');
    res.json(franchise);
  }));

  app.get('/api/franchises/:franchiseId/current-roster', route(async (req, res) => {
    res.json(await repo.currentRoster(parse(franchiseId, req.params.franchiseId)));
  }));

  app.get('/api/teams/:teamId/:season/roster', route(async (req, res) => {
    const [team, year] = [parse(teamId, req.params.teamId), parse(season, req.params.season)];
    const roster = await oneRelease(res, () => repo.roster(team, year, access(req)));
    if (!roster) throw notFound('Team season');
    if (access(req).scouting) audit({ event: 'scouting_read', user: req.user?.id ?? null, via: 'rest', teamId: team, season: year });
    res.json(roster);
  }));

  app.get('/api/leaders/batting', route(async (req, res) => {
    const params = parse(schemas.battingLeaders, req.query);
    res.json({ ...params, label: BATTING_STATS[params.stat].label, rows: await repo.battingLeaders(params) });
  }));

  app.get('/api/leaders/pitching', route(async (req, res) => {
    const params = parse(schemas.pitchingLeaders, req.query);
    res.json({ ...params, label: PITCHING_STATS[params.stat].label, rows: await repo.pitchingLeaders(params) });
  }));

  // Performance movers: the largest season-over-season changes, with minimum playing time in both seasons.
  app.get('/api/movers/batting', route(async (req, res) => {
    const params = parse(schemas.battingMovers, req.query);
    const spec = BATTING_MOVER_STATS[params.stat];
    res.json({ ...params, previousSeason: params.season - 1, label: spec.label, better: spec.better, rows: await repo.battingMovers(params) });
  }));

  app.get('/api/movers/pitching', route(async (req, res) => {
    const params = parse(schemas.pitchingMovers, req.query);
    const spec = PITCHING_MOVER_STATS[params.stat];
    res.json({ ...params, previousSeason: params.season - 1, label: spec.label, better: spec.better, rows: await repo.pitchingMovers(params) });
  }));

  // Operational data: the ops role only, and every read is audited.
  app.use('/api/ops', requireRole('ops', audit), (req, _res, next) => {
    audit({ event: 'ops_read', user: req.user?.id ?? null, path: req.originalUrl });
    next();
  });
  app.get('/api/ops/summary', route(async (_req, res) => { res.json(await repo.opsSummary()); }));

  app.get('/api/ops/id-exceptions', route(async (req, res) => {
    res.json(await repo.idExceptions(parse(schemas.page, req.query)));
  }));

  // AI assistant: stricter rate limit, because each question costs model tokens.
  app.post(
    '/api/assistant',
    requireRole('assistant', audit),
    rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false }),
    route(async (req, res) => {
      if (!assistant) throw new HttpError(503, 'The assistant is not configured (set ANTHROPIC_API_KEY).');
      const { question } = parse(schemas.assistant, req.body);
      const user = req.user?.id ?? null;
      try {
        const result = await askAssistant(assistant.client, assistant.model, repo, question, {
          tools: toolsFor(req.user?.roles ?? new Set()),
          access: access(req),
        });
        audit({ event: 'assistant_question', user, question: question.slice(0, 500), tools: result.toolCalls.map((t) => t.name), outcome: 'answered' });
        res.json(result);
      } catch (err) {
        audit({ event: 'assistant_question', user, question: question.slice(0, 500), tools: [], outcome: 'failed' });
        throw err;
      }
    }),
  );

  const yoga = createGraphQL(repo, audit);
  app.use(yoga.graphqlEndpoint, yoga);

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));

  app.use((err: Error & { status?: number; details?: string[] }, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ReleaseChangedError) {
      res.status(503).set('Retry-After', '1').json({ error: err.message });
      return;
    }
    if (err instanceof ReleaseUnverifiedError) {
      // An unverified read is never returned (SR-005); the cause is logged, not shown.
      log.error?.(JSON.stringify({ path: req.originalUrl, error: 'release confirmation failed', cause: String(err.cause) }));
      res.status(503).set('Retry-After', '5').json({ error: err.message });
      return;
    }
    if (err instanceof NotPublishedError) {
      res.status(503).set('Retry-After', '3600').json({ error: err.message, code: err.code });
      return;
    }
    if (err instanceof DataUnavailableError) {
      log.error?.(JSON.stringify({ path: req.originalUrl, error: 'data warehouse unavailable', cause: String(err.cause) }));
      res.status(503).set('Retry-After', '30').json({ error: err.message });
      return;
    }
    const status = err.status ?? 500;
    if (status >= 500) log.error?.(JSON.stringify({ path: req.originalUrl, error: err.message }));
    res.status(status).json({
      error: status >= 500 && status !== 503 ? 'Internal server error' : err.message,
      ...(err.details ? { details: err.details } : {}),
    });
  });

  return app;
}
