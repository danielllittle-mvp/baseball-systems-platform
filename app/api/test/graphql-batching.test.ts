// SR-003: a watchlist query costs a constant number of data queries, whatever its size.
// An instrumented in-memory data source stands in for Snowflake and counts every GOLD data query;
// the release check (GOLD.RELEASE) is left out, as in the review's counts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createCache } from '../src/cache.js';
import type { DataSource, Row } from '../src/db/types.js';

function instrumentedSource() {
  const gold: string[] = [];
  const source: DataSource = {
    name: 'instrumented',
    async query<T = Row>(sql: string, binds: (string | number)[] = []): Promise<T[]> {
      if (/\bGOLD\./.test(sql) && !/\bGOLD\.RELEASE\b/.test(sql)) gold.push(sql.replace(/\s+/g, ' '));
      const ids = binds.map(String);
      let rows: Row[] = [];
      if (/FROM GOLD\.DIM_PLAYER WHERE PLAYER_ID IN/.test(sql)) {
        rows = ids.filter((id) => id !== 'gone01').map((id) => ({ playerId: id, playerName: `Player ${id}`, primaryPosition: 'SS' }));
      } else if (/FROM GOLD\.PLAYER_SEASON_BATTING WHERE PLAYER_ID IN/.test(sql)) {
        rows = ids.flatMap((id) => [2024, 2025].map((season) => ({ playerId: id, season, teams: 'XYZ', plateAppearances: 600, ops: 0.8 })));
      } else if (/FROM GOLD\.PLAYER_SEASON_PITCHING WHERE PLAYER_ID IN/.test(sql)) {
        rows = ids.filter((id) => id.endsWith('1')).map((id) => ({ playerId: id, season: 2025, teams: 'XYZ', ipOuts: 30, era: 3.0 }));
      }
      return rows as T[];
    },
    async close() {},
  };
  return { source, gold };
}

// The query the web watchlist sends (app/web/src/lib/api.ts); keep the two in step.
const watchlistQuery = (ids: string[]) => ({
  query: `query Watchlist(${ids.map((_, i) => `$p${i}: ID!`).join(', ')}) {
      ${ids.map((_, i) => `p${i}: player(id: $p${i}) { ...W }`).join(' ')} }
    fragment W on Player { id name primaryPosition lastTeamId lastSeason
      battingSeasons { season teams plateAppearances homeRuns battingAvg onBasePct sluggingPct ops }
      pitchingSeasons { season teams ipOuts era whip strikeouts kPer9 } }`,
  variables: Object.fromEntries(ids.map((id, i) => [`p${i}`, id])),
});

const ids = (n: number) => Array.from({ length: n }, (_, i) => `player${String(i).padStart(2, '0')}`);

for (const size of [1, 5, 10, 25, 50]) {
  test(`a ${size}-player watchlist costs three data queries (players, batting, pitching)`, async () => {
    const { source, gold } = instrumentedSource();
    const app = createApp({ db: source, cache: createCache({ ttlMs: 0 }), logger: {},
      auth: { config: { mode: 'none', roleClaim: 'roles', roleMap: {} } } });
    const res = await request(app).post('/api/graphql').send(watchlistQuery(ids(size))).expect(200);
    assert.equal(res.body.errors, undefined);
    assert.equal(Object.keys(res.body.data).length, size);
    assert.equal(gold.length, 3, gold.join('\n'));
  });
}

test('batched seasons reach the right players; a missing player and a player with no pitching are handled', async () => {
  const { source } = instrumentedSource();
  const app = createApp({ db: source, cache: createCache({ ttlMs: 0 }), logger: {},
    auth: { config: { mode: 'none', roleClaim: 'roles', roleMap: {} } } });
  const res = await request(app).post('/api/graphql').send(watchlistQuery(['player01', 'player02', 'gone01', 'player01'])).expect(200);
  assert.equal(res.body.errors, undefined);
  const { p0, p1, p2, p3 } = res.body.data;
  assert.deepEqual(p0.battingSeasons.map((s: { season: number }) => s.season), [2024, 2025]);
  assert.deepEqual(p0.pitchingSeasons, [{ season: 2025, teams: 'XYZ', ipOuts: 30, era: 3, whip: null, strikeouts: null, kPer9: null }]);
  assert.deepEqual(p1.pitchingSeasons, []);
  assert.equal(p2, null);
  assert.deepEqual(p3, p0); // the same player twice is loaded once and returned twice
});

test('a failed field is reported with its path, masked, so the client can keep the rest (product review)', async () => {
  const source: DataSource = {
    name: 'seasons-down',
    async query<T = Row>(sql: string, binds: (string | number)[] = []): Promise<T[]> {
      if (/FROM GOLD\.DIM_PLAYER WHERE PLAYER_ID IN/.test(sql)) return binds.map((id) => ({ playerId: id, playerName: `Player ${id}` })) as T[];
      if (/PLAYER_SEASON_BATTING/.test(sql)) throw new Error('statement timed out: internal detail');
      return [] as T[];
    },
    async close() {},
  };
  const app = createApp({ db: source, cache: createCache({ ttlMs: 0 }), logger: {},
    auth: { config: { mode: 'none', roleClaim: 'roles', roleMap: {} } } });
  const res = await request(app).post('/api/graphql').send(watchlistQuery(['player01', 'player02'])).expect(200);
  const errors = res.body.errors as { message: string; path?: (string | number)[] }[];
  assert.ok(errors.length > 0);
  for (const e of errors) {
    assert.equal(e.message, 'Unexpected error.');                  // the cause stays masked
    assert.deepEqual(e.path?.slice(1), ['battingSeasons']);        // but the failed field is named
    assert.match(String(e.path?.[0]), /^p[01]$/);
  }
  assert.doesNotMatch(JSON.stringify(res.body), /internal detail/);
});
