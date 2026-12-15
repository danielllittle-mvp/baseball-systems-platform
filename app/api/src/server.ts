import Anthropic from '@anthropic-ai/sdk';
import { createApp } from './app.js';
import { createTokenVerifier, validateAuthConfig } from './auth.js';
import { createCache } from './cache.js';
import { loadConfig } from './config.js';
import { createSnowflakeSource } from './db/snowflake.js';

const config = loadConfig();
validateAuthConfig(config.auth, config.host, config.allowUnauthenticated); // refuse unsafe settings at startup
const db = createSnowflakeSource(config.snowflake);
const scoutingDb = config.snowflakeScouting ? createSnowflakeSource(config.snowflakeScouting) : null;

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
  auth: { config: config.auth, verify: config.auth.mode === 'oidc' ? createTokenVerifier(config.auth) : null },
  scoutingDb,
});
if (config.auth.mode === 'none') {
  console.warn(JSON.stringify({ msg: 'AUTH_MODE=none: every request acts as a local user with all roles', host: config.host }));
}

const server = app.listen(config.port, config.host, () => {
  console.log(JSON.stringify({ msg: 'baseball-systems-api listening', host: config.host, port: config.port, auth: config.auth.mode,
    assistant: Boolean(assistant) }));
});

const shutdown = async () => {
  server.close();
  await db.close();
  await scoutingDb?.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
