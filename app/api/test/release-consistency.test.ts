// Cached results never cross GOLD releases: a publish between two requests is detected by
// the first query that reaches the database, and every response names its release.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createCache } from '../src/cache.js';
import type { DataSource } from '../src/db/types.js';
import { RELEASE_SQL } from '../src/release.js';

/** A stand-in for Snowflake whose GOLD release can be swapped mid-test. */
function fakeGold() {
  // swaps: releases to publish, one each time a player profile is read (a publish mid-request)
  // timeoutAfterProfile: release checks time out once a player profile has been read
  const state = { release: 'R1', leaderQueries: 0, releaseQueries: 0, swaps: [] as string[], timeoutAfterProfile: false,
    profileRead: false };
  const db: DataSource = {
    name: 'fake',
    async query<T>(sql: string): Promise<T[]> {
      if (sql === RELEASE_SQL) {
        state.releaseQueries += 1;
        if (state.timeoutAfterProfile && state.profileRead) throw new Error('timeout');
        return [{ releaseId: state.release }] as T[];
      }
      if (sql.includes('FROM GOLD.PLAYER_SEASON_BATTING b JOIN')) {
        state.leaderQueries += 1;
        return [{ playerId: 'p1', playerName: 'Leader', value: state.release === 'R1' ? 50 : 60 }] as T[];
      }
      if (sql.includes('FROM GOLD.DIM_PLAYER WHERE PLAYER_ID = ?')) {
        const read = state.release;
        state.profileRead = true;
        const next = state.swaps.shift();
        if (next) state.release = next; // published right after the profile was read
        return [{ playerId: 'p1', lastRelease: read }] as T[];
      }
      if (sql.includes('FROM GOLD.PLAYER_CAREER_BATTING')) return [{ playerId: 'p1', release: state.release }] as T[];
      return [];
    },
    async close() {},
  };
  return { db, state };
}

const clock = { t: 0 };

function appOn(db: DataSource) {
  clock.t = 1_000_000;
  return createApp({
    now: () => clock.t,
    db,
    cache: createCache({ ttlMs: 5 * 60 * 1000 }), // a long cache lifetime, as in production
    releaseCheckMs: 60 * 60 * 1000, // and an interval long enough to prove it is not what catches the publish
    logger: {},
    auth: { config: { mode: 'none', roleClaim: 'roles', roleMap: {} } },
  });
}

const leaders = '/api/leaders/batting?season=2025&stat=hr';

test('a fresh query after a publish clears cached results from the old release', async () => {
  const { db, state } = fakeGold();
  const app = appOn(db);

  const first = await request(app).get(leaders).expect(200);
  assert.equal(first.headers['x-gold-release'], 'R1');
  assert.equal(first.body.rows[0].value, 50);
  await request(app).get(leaders).expect(200);
  assert.equal(state.leaderQueries, 1, 'second leaderboard request is served from cache');

  state.release = 'R2'; // the pipeline publishes a new release...
  clock.t += 2000; // ...and the next request arrives more than a second after the last release check

  // The player profile is not cached: its query confirms the release first and sees R2.
  const player = await request(app).get('/api/players/abcdeab01').expect(200);
  assert.equal(player.headers['x-gold-release'], 'R2');
  assert.equal(player.body.profile.lastRelease, 'R2');

  // The leaderboard is no longer served from the old release's cache.
  const after = await request(app).get(leaders).expect(200);
  assert.equal(after.headers['x-gold-release'], 'R2');
  assert.equal(after.body.rows[0].value, 60);
  assert.equal(state.leaderQueries, 2);
});

test('release checks before queries are limited to one a second', async () => {
  const { db, state } = fakeGold();
  const app = appOn(db);
  await request(app).get(leaders).expect(200);
  clock.t += 2000;
  const before = state.releaseQueries;
  await Promise.all(['abc', 'abd', 'abe'].map((q) => request(app).get(`/api/players?q=${q}`).expect(200)));
  assert.ok(state.releaseQueries - before <= 1, `expected at most one more release check, saw ${state.releaseQueries - before}`);
});

// Design review DA-007: a response built from several queries never mixes two releases.
test('a player profile read across a publish is re-read from the new release', async () => {
  const { db, state } = fakeGold();
  const app = appOn(db);
  state.swaps = ['R2']; // R2 goes live after the profile query and before the career query
  const res = await request(app).get('/api/players/abcdeab01').expect(200);
  assert.equal(res.body.profile.lastRelease, 'R2');
  assert.equal(res.body.career.batting.release, 'R2');
  assert.equal(res.headers['x-gold-release'], 'R2'); // the release the whole response came from
});

test('a response that cannot be read from one release is refused, not mixed', async () => {
  const { db, state } = fakeGold();
  const app = appOn(db);
  state.swaps = ['R2', 'R3']; // published again during the retry
  const res = await request(app).get('/api/players/abcdeab01').expect(503);
  assert.match(res.body.error, /republished/);
  assert.equal(res.headers['retry-after'], '1');
});

test('a profile read with no publish in between needs no retry', async () => {
  const { db, state } = fakeGold();
  const app = appOn(db);
  const res = await request(app).get('/api/players/abcdeab01').expect(200);
  assert.equal(res.body.profile.lastRelease, 'R1');
  assert.equal(res.body.career.batting.release, 'R1');
  assert.equal(state.swaps.length, 0);
});

test('the liveness check is not labeled with a release', async () => {
  const { db } = fakeGold();
  const res = await request(appOn(db)).get('/api/health').expect(200);
  assert.equal(res.headers['x-gold-release'], undefined);
});

// SR-005: when the final release confirmation fails, the response is refused, not certified.
test('a profile whose final release confirmation times out is refused, not labeled with the old release', async () => {
  const { db, state } = fakeGold();
  const app = appOn(db);
  state.swaps = ['R2'];             // R2 goes live after the profile query (a mixed read)...
  state.timeoutAfterProfile = true; // ...and the confirmation that would have seen it times out
  const res = await request(app).get('/api/players/abcdeab01').expect(503);
  assert.match(res.body.error, /could not be confirmed/);
  assert.equal(res.headers['retry-after'], '5');
  assert.equal(res.body.profile, undefined);
});
