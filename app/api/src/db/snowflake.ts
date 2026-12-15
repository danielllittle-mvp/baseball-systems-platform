// The API's data source: a small Snowflake connection pool using the read-only
// BASEBALL_APP_READER role (GOLD and OPS only) on the BASEBALL_APP_WH warehouse, which
// suspends after 60 idle seconds.  The API's cache and Snowflake's result cache absorb
// repeated reads, so interactive traffic keeps the warehouse busy as little as possible.
import fs from 'node:fs';
import snowflake from 'snowflake-sdk';
import type { SnowflakeConfig } from '../config.js';
import { normalizeRow } from './normalize.js';
import type { DataSource, Row } from './types.js';

export function createSnowflakeSource(cfg: SnowflakeConfig): DataSource {
  snowflake.configure({ logLevel: 'WARN' });
  const options: snowflake.ConnectionOptions = {
    account: cfg.account,
    username: cfg.user,
    role: cfg.role,
    warehouse: cfg.warehouse,
    database: cfg.database,
    application: 'baseball-systems-api',
    clientSessionKeepAlive: true,
  };
  if (cfg.privateKeyPath) {
    options.authenticator = 'SNOWFLAKE_JWT';
    options.privateKey = fs.readFileSync(cfg.privateKeyPath, 'utf8');
  } else {
    options.password = cfg.password;
  }
  const pool = snowflake.createPool(options, { max: cfg.poolSize, min: 0 });

  return {
    name: 'snowflake',
    query<T = Row>(sql: string, binds: (string | number)[] = []): Promise<T[]> {
      return pool.use(
        (conn) =>
          new Promise<T[]>((resolve, reject) => {
            conn.execute({
              sqlText: sql,
              binds,
              fetchAsString: ['Date'], // DATE as 'YYYY-MM-DD', not a timezone-shifted Date
              complete: (err, _stmt, rows) =>
                err ? reject(err) : resolve(((rows ?? []) as Row[]).map(normalizeRow) as T[]),
            });
          }),
      );
    },
    async close() {
      await pool.drain();
      await pool.clear();
    },
  };
}
