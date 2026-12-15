import { createApp, type AppOptions } from '../src/app.js';
import { createCache } from '../src/cache.js';
import { loadConfig } from '../src/config.js';
import { createSnowflakeSource } from '../src/db/snowflake.js';
import type { DataSource } from '../src/db/types.js';
import { recordingSource, replaySource } from './recording.js';

/** A data source for tests: recorded results by default, or live Snowflake GOLD (see recording.ts). */
export function testSource(): DataSource {
  if (process.env.TEST_DATA_SOURCE !== 'snowflake') return replaySource();
  const live = createSnowflakeSource(loadConfig().snowflake);
  return process.env.TEST_RECORD === '1' ? recordingSource(live) : live;
}

export async function testApp(options: Partial<AppOptions> = {}): Promise<{ app: ReturnType<typeof createApp>; db: DataSource }> {
  const db = testSource();
  // Local mode (all roles) unless a test supplies its own authentication; scouting reads use
  // the same recorded source, standing in for the separate Snowflake scouting connection.
  const app = createApp({
    db,
    cache: createCache({ ttlMs: 0 }),
    logger: {},
    auth: { config: { mode: 'none', roleClaim: 'roles', roleMap: {} } },
    scoutingDb: db,
    ...options,
  });
  return { app, db };
}
