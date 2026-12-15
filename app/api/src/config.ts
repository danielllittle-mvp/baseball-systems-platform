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
  corsOrigins: string[];
  cacheTtlMs: number;
  /** How often the API checks GOLD.RELEASE and clears its cache after a new release. */
  releaseCheckMs: number;
  /** Club whose perspective the UI highlights (a Lahman franchise id); configuration, not code. */
  homeFranchiseId: string | null;
  anthropic: { apiKey: string | null; model: string };
  snowflake: SnowflakeConfig;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const home = (env.HOME_FRANCHISE_ID ?? '').trim().toUpperCase();
  return {
    port: Number(env.PORT ?? 4000),
    corsOrigins: (env.CORS_ORIGINS ?? 'http://localhost:5173').split(',').map((s) => s.trim()),
    cacheTtlMs: Number(env.CACHE_TTL_MS ?? 5 * 60 * 1000),
    releaseCheckMs: Number(env.RELEASE_CHECK_MS ?? 60 * 1000),
    homeFranchiseId: /^[A-Z]{2,4}$/.test(home) ? home : null,
    anthropic: { apiKey: env.ANTHROPIC_API_KEY || null, model: env.ANTHROPIC_MODEL ?? 'claude-sonnet-5-5' },
    snowflake: {
      account: env.SNOWFLAKE_ACCOUNT ?? '',
      user: env.SNOWFLAKE_APP_USER ?? env.SNOWFLAKE_USER ?? '',
      password: env.SNOWFLAKE_APP_PASSWORD ?? env.SNOWFLAKE_PASSWORD,
      privateKeyPath: env.SNOWFLAKE_APP_PRIVATE_KEY_PATH ?? env.SNOWFLAKE_PRIVATE_KEY_PATH,
      role: env.SNOWFLAKE_APP_ROLE ?? 'BASEBALL_APP_READER',
      warehouse: env.SNOWFLAKE_APP_WAREHOUSE ?? 'BASEBALL_APP_WH',
      database: env.SNOWFLAKE_DATABASE ?? 'BASEBALL_OPS',
      poolSize: Number(env.SNOWFLAKE_POOL_SIZE ?? 4),
    },
  };
}
