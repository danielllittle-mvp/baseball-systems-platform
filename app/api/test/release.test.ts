import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCache } from '../src/cache.js';
import type { DataSource } from '../src/db/types.js';
import { RELEASE_SQL, createReleaseWatcher } from '../src/release.js';

function fakeDb(releases: (string | Error)[]): DataSource & { calls: number } {
  const db = {
    name: 'fake',
    calls: 0,
    async query<T>(sql: string): Promise<T[]> {
      assert.equal(sql, RELEASE_SQL);
      const next = releases[Math.min(db.calls++, releases.length - 1)];
      if (next instanceof Error) throw next;
      return [{ releaseId: next }] as T[];
    },
    async close() {},
  };
  return db;
}

test('a new GOLD release clears cached responses; the same release keeps them', async () => {
  let clock = 0;
  const cache = createCache({ ttlMs: 60_000 });
  const db = fakeDb(['20261214T060000', '20261214T060000', '20261214T133000']);
  const watcher = createReleaseWatcher({ db, cache, intervalMs: 60_000, now: () => clock });
  let loads = 0;
  const standings = () => cache.wrap('standings:2025', async () => ++loads);

  await watcher.refresh();
  assert.equal(watcher.current(), '20261214T060000');
  await standings();
  await standings();
  assert.equal(loads, 1); // cached

  clock = 30_000;
  await watcher.refresh(); // within the interval: no query
  assert.equal(db.calls, 1);

  clock = 61_000;
  await watcher.refresh(); // same release: cache kept
  await standings();
  assert.equal(loads, 1);

  clock = 122_000;
  await watcher.refresh(); // new release went live: cache cleared
  assert.equal(watcher.current(), '20261214T133000');
  await standings();
  assert.equal(loads, 2);
});

test('a failed check keeps the cache and is retried after the interval', async () => {
  let clock = 0;
  const errors: unknown[] = [];
  const cache = createCache({ ttlMs: 60_000 });
  const db = fakeDb(['20261214T060000', new Error('warehouse suspended'), '20261214T060000']);
  const watcher = createReleaseWatcher({ db, cache, intervalMs: 60_000, now: () => clock, onError: (e) => errors.push(e) });
  await watcher.refresh();
  let loads = 0;
  await cache.wrap('k', async () => ++loads);

  clock = 61_000;
  await watcher.refresh();
  assert.equal(errors.length, 1);
  assert.equal(watcher.current(), '20261214T060000');
  await cache.wrap('k', async () => ++loads);
  assert.equal(loads, 1);

  clock = 122_000;
  await watcher.refresh();
  assert.equal(db.calls, 3);
});

test('concurrent requests share one release check', async () => {
  const db = fakeDb(['20261214T060000']);
  const watcher = createReleaseWatcher({ db, cache: createCache({ ttlMs: 0 }), intervalMs: 60_000 });
  await Promise.all([watcher.refresh(), watcher.refresh(), watcher.refresh()]);
  assert.equal(db.calls, 1);
});

test('a check before a query runs whenever the last check is older than its limit', async () => {
  let clock = 0;
  const db = fakeDb(['20261214T060000', '20261214T133000']);
  const cache = createCache({ ttlMs: 60_000 });
  const watcher = createReleaseWatcher({ db, cache, intervalMs: 60_000, now: () => clock });
  await watcher.refresh();
  clock = 500;
  await watcher.refresh({ maxAgeMs: 1000 }); // too soon: no query
  assert.equal(db.calls, 1);
  clock = 1500;
  await watcher.refresh({ maxAgeMs: 1000 }); // far sooner than the interval, but past the limit
  assert.equal(db.calls, 2);
  assert.equal(watcher.current(), '20261214T133000');
});
