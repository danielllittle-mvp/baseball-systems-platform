import type { AuthConfig, Role } from './auth.js';

export interface SnowflakeConfig {
  account: string;
  user: string;
  password?: string;
  privateKeyPath?: string;
  role: string;
  warehouse: string;
  database: string;
  poolSize: number;
}

export interface AppConfig {
  port: number;
  /** Address to listen on.  127.0.0.1 by default; containers set 0.0.0.0. */
  host: string;
  auth: AuthConfig;
  /** Must be 'local-only' to run AUTH_MODE=none on a non-loopback address (see auth.ts). */
  allowUnauthenticated: string | undefined;
  corsOrigins: string[];
  cacheTtlMs: number;
  /** Longest time a response served entirely from cache can lag a new release; queries always confirm it. */
  releaseCheckMs: number;
  /** Club whose perspective the UI highlights (a Lahman franchise id); configuration, not code. */
  homeFranchiseId: string | null;
  anthropic: { apiKey: string | null; model: string };
  snowflake: SnowflakeConfig;
  /** Same service user, Snowflake scouting role: used only for users with the scouting role. */
  snowflakeScouting: SnowflakeConfig | null;
}

function parseRoleMap(raw: string | undefined): Record<string, Role> {
  if (!raw) return {};
  const parsed = JSON.parse(raw) as Record<string, string>;
  return Object.fromEntries(Object.entries(parsed).map(([claim, role]) => [claim, role as Role]));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const home = (env.HOME_FRANCHISE_ID ?? '').trim().toUpperCase();
  const snowflake: SnowflakeConfig = {
    account: env.SNOWFLAKE_ACCOUNT ?? '',
    user: env.SNOWFLAKE_APP_USER ?? env.SNOWFLAKE_USER ?? '',
    password: env.SNOWFLAKE_APP_PASSWORD ?? env.SNOWFLAKE_PASSWORD,
    privateKeyPath: env.SNOWFLAKE_APP_PRIVATE_KEY_PATH ?? env.SNOWFLAKE_PRIVATE_KEY_PATH,
    role: env.SNOWFLAKE_APP_ROLE ?? 'BASEBALL_APP_READER',
    warehouse: env.SNOWFLAKE_APP_WAREHOUSE ?? 'BASEBALL_APP_WH',
    database: env.SNOWFLAKE_DATABASE ?? 'BASEBALL_OPS',
    poolSize: Number(env.SNOWFLAKE_POOL_SIZE ?? 4),
  };
  const scoutingRole = env.SNOWFLAKE_SCOUTING_ROLE ?? 'BASEBALL_SCOUTING_READER';
  return {
    port: Number(env.PORT ?? 4000),
    host: env.HOST ?? '127.0.0.1',
    auth: {
      mode: env.AUTH_MODE === 'none' ? 'none' : 'oidc', // secure by default
      issuer: env.OIDC_ISSUER,
      audience: env.OIDC_AUDIENCE,
      jwksUri: env.OIDC_JWKS_URI,
      roleClaim: env.OIDC_ROLE_CLAIM ?? 'roles',
      roleMap: parseRoleMap(env.ROLE_MAP),
    },
    allowUnauthenticated: env.ALLOW_UNAUTHENTICATED,
    corsOrigins: (env.CORS_ORIGINS ?? 'http://localhost:5173').split(',').map((s) => s.trim()),
    cacheTtlMs: Number(env.CACHE_TTL_MS ?? 5 * 60 * 1000),
    releaseCheckMs: Number(env.RELEASE_CHECK_MS ?? 10 * 1000),
    homeFranchiseId: /^[A-Z]{2,4}$/.test(home) ? home : null,
    anthropic: { apiKey: env.ANTHROPIC_API_KEY || null, model: env.ANTHROPIC_MODEL ?? 'claude-sonnet-5-5' },
    snowflake,
    snowflakeScouting: scoutingRole === 'off' ? null : { ...snowflake, role: scoutingRole, poolSize: 2 },
  };
}
