import Anthropic from '@anthropic-ai/sdk';
import { createApp } from './app.js';
import { createCache } from './cache.js';
import { loadConfig } from './config.js';
import { createSnowflakeSource } from './db/snowflake.js';

const config = loadConfig();
const db = createSnowflakeSource(config.snowflake);

const assistant = config.anthropic.apiKey
  ? { client: new Anthropic({ apiKey: config.anthropic.apiKey }), model: config.anthropic.model }
  : null;

const app = createApp({
  db,
  cache: createCache({ ttlMs: config.cacheTtlMs }),
  releaseCheckMs: config.releaseCheckMs,
  corsOrigins: config.corsOrigins,
  homeFranchiseId: config.homeFranchiseId,
  assistant,
});

const server = app.listen(config.port, () => {
  console.log(JSON.stringify({ msg: 'baseball-systems-api listening', port: config.port, dataSource: db.name,
    assistant: Boolean(assistant) }));
});

const shutdown = async () => {
  server.close();
  await db.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
