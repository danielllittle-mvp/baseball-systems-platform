// Performance movers: the API's filters, ordering and validation, on an instrumented data source,
// and the same endpoints live against published GOLD when the Snowflake suite runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createCache } from '../src/cache.js';
import { isMissingObject, type DataSource, type Row } from '../src/db/types.js';
import { testApp } from './helpers.js';

function failing(err: Error) {
  const db: DataSource = {
    name: 'failing',
    async query<T = Row>(sql: string): Promise<T[]> {
      if (/PLAYER_(BATTING|PITCHING)_CHANGES/.test(sql)) throw err;
      return [] as T[];
    },
    async close() {},
  };
  return createApp({ db, cache: createCache({ ttlMs: 60_000 }), logger: {},
    auth: { config: { mode: 'none', roleClaim: 'roles', roleMap: {} } } });
}

/** What the Snowflake driver reports for a table that is not in the published schema yet. */
const missingTable = () => Object.assign(
  new Error("SQL compilation error:\nObject 'GOLD.PLAYER_BATTING_CHANGES' does not exist or not authorized."),
  { code: '002003', sqlState: '42S02' });

test('before the movers tables are published, the API says so instead of an internal error', async () => {
  for (const path of ['/api/movers/batting?season=2025', '/api/movers/pitching?season=2025']) {
    const res = await request(failing(missingTable())).get(path).expect(503);
    assert.equal(res.body.code, 'not_published');
    assert.equal(res.body.error, 'This data will appear after the next data refresh.');
    assert.equal(res.headers['retry-after'], '3600');
  }
});

test('any other failure is still an internal error', async () => {
  const res = await request(failing(new Error('syntax error line 1'))).get('/api/movers/batting?season=2025').expect(500);
  assert.equal(res.body.code, undefined);
  assert.equal(res.body.error, 'Internal server error');
});

test('the missing-object test recognizes the driver error by code, SQLSTATE or message, and nothing else', () => {
  assert.equal(isMissingObject(missingTable()), true);
  assert.equal(isMissingObject({ code: 2003 }), true);
  assert.equal(isMissingObject({ sqlState: '42S02' }), true);
  assert.equal(isMissingObject(new Error('Network error')), false);
  assert.equal(isMissingObject(null), false);
});

function capturing() {
  const queries: { sql: string; binds: (string | number)[] }[] = [];
  const db: DataSource = {
    name: 'capturing',
    async query<T = Row>(sql: string, binds: (string | number)[] = []): Promise<T[]> {
      if (/PLAYER_(BATTING|PITCHING)_CHANGES/.test(sql)) {
        queries.push({ sql: sql.replace(/\s+/g, ' '), binds });
        return [{ playerId: 'aa01', playerName: 'Al Able', teams: 'XYZ', prevTeams: 'XYZ', prevSeason: 2024,
          plateAppearances: 650, prevPlateAppearances: 600, previous: 0.72, current: 0.845, change: 0.125 }] as T[];
      }
      return [] as T[];
    },
    async close() {},
  };
  const app = createApp({ db, cache: createCache({ ttlMs: 0 }), logger: {},
    auth: { config: { mode: 'none', roleClaim: 'roles', roleMap: {} } } });
  return { app, queries };
}

test('improving OPS lists only players who improved, largest gain first, with the minimum PA in both seasons', async () => {
  const { app, queries } = capturing();
  const res = await request(app).get('/api/movers/batting?season=2025&stat=ops&direction=improving&minPa=300').expect(200);
  assert.equal(res.body.label, 'OPS');
  assert.equal(res.body.previousSeason, 2024);
  assert.equal(res.body.better, 'higher');
  assert.deepEqual(res.body.rows[0], { playerId: 'aa01', playerName: 'Al Able', teams: 'XYZ', prevTeams: 'XYZ', prevSeason: 2024,
    plateAppearances: 650, prevPlateAppearances: 600, previous: 0.72, current: 0.845, change: 0.125 });
  const [q] = queries;
  assert.deepEqual(q!.binds, [2025, 300, 300]);
  assert.match(q!.sql, /c\.PLATE_APPEARANCES >= \? AND c\.PREV_PLATE_APPEARANCES >= \?/);
  assert.match(q!.sql, /c\.OPS_CHANGE > 0 ORDER BY c\.OPS_CHANGE DESC/);
});

test('declining OPS lists only players who declined, largest drop first', async () => {
  const { app, queries } = capturing();
  await request(app).get('/api/movers/batting?season=2025&stat=ops&direction=declining').expect(200);
  assert.match(queries[0]!.sql, /c\.OPS_CHANGE < 0 ORDER BY c\.OPS_CHANGE ASC/);
  assert.deepEqual(queries[0]!.binds, [2025, 300, 300]); // default minimum: 300 PA
});

test('for ERA and WHIP lower is better: an improving pitcher\'s ERA went down', async () => {
  const { app, queries } = capturing();
  const res = await request(app).get('/api/movers/pitching?season=2025&stat=era&minIp=50').expect(200);
  assert.equal(res.body.better, 'lower');
  assert.match(queries[0]!.sql, /c\.ERA_CHANGE < 0 ORDER BY c\.ERA_CHANGE ASC/);
  assert.deepEqual(queries[0]!.binds, [2025, 150, 150]); // innings as outs recorded, in both seasons
  await request(app).get('/api/movers/pitching?season=2025&stat=k9&direction=improving').expect(200);
  assert.match(queries[1]!.sql, /c\.K_PER_9_CHANGE > 0 ORDER BY c\.K_PER_9_CHANGE DESC/); // more strikeouts is better
});

test('movers requests are validated', async () => {
  const { app, queries } = capturing();
  await request(app).get('/api/movers/batting?season=2025&stat=hr').expect(400);          // not a mover metric
  await request(app).get('/api/movers/batting?season=2025&direction=sideways').expect(400);
  await request(app).get('/api/movers/pitching?season=1700').expect(400);
  await request(app).get('/api/movers/batting?season=2025&stat=ops;DROP').expect(400);
  assert.equal(queries.length, 0);
});

test('live: movers from published GOLD respect the direction and the minimum in both seasons',
  { skip: process.env.TEST_DATA_SOURCE !== 'snowflake' && 'runs against published GOLD (npm run test:snowflake)' }, async () => {
    const { app } = await testApp();
    const res = await request(app).get('/api/movers/batting?season=2025&stat=ops&direction=improving&minPa=300').expect(200);
    const rows = res.body.rows as { change: number; plateAppearances: number; prevPlateAppearances: number; prevSeason: number }[];
    assert.ok(rows.length > 0);
    for (const r of rows) {
      assert.ok(r.change > 0 && r.plateAppearances >= 300 && r.prevPlateAppearances >= 300 && r.prevSeason === 2024);
    }
    assert.deepEqual(rows.map((r) => r.change), [...rows.map((r) => r.change)].sort((a, b) => b - a));
  });
