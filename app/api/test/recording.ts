// Record and replay of database results for the API tests.
//
// Replay (default): every query the tests issue is answered from test/recordings,
// so the HTTP, validation, GraphQL, and assistant layers are tested on every pull
// request without credentials.  A query with no recording fails the test, which is
// how a changed or new SQL statement is caught.
//
// Live: TEST_DATA_SOURCE=snowflake runs the same tests against published GOLD in
// Snowflake.  Adding TEST_RECORD=1 refreshes the recordings from that run.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataSource, Row } from '../src/db/types.js';

const RECORDINGS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'recordings');

export function recordingKey(sql: string, binds: (string | number)[] = []): string {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha256').update(JSON.stringify([normalized, binds])).digest('hex').slice(0, 16);
}

interface Recording {
  sql: string;
  binds: (string | number)[];
  rows: Row[];
}

export function replaySource(): DataSource {
  return {
    name: 'replay',
    async query<T = Row>(sql: string, binds: (string | number)[] = []): Promise<T[]> {
      const file = path.join(RECORDINGS, `${recordingKey(sql, binds)}.json`);
      if (!fs.existsSync(file)) {
        throw new Error(
          `No recording for this query; refresh with: npm run test:record (needs Snowflake settings).\n${sql}\n${JSON.stringify(binds)}`,
        );
      }
      return (JSON.parse(fs.readFileSync(file, 'utf8')) as Recording).rows as T[];
    },
    async close() {},
  };
}

export function recordingSource(inner: DataSource): DataSource {
  fs.mkdirSync(RECORDINGS, { recursive: true });
  return {
    name: inner.name,
    async query<T = Row>(sql: string, binds: (string | number)[] = []): Promise<T[]> {
      const rows = await inner.query<T>(sql, binds);
      const recording: Recording = { sql: sql.replace(/\s+/g, ' ').trim(), binds, rows: rows as Row[] };
      fs.writeFileSync(path.join(RECORDINGS, `${recordingKey(sql, binds)}.json`), JSON.stringify(recording, null, 1) + '\n');
      return rows;
    },
    close: () => inner.close(),
  };
}
