import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCache } from '../src/cache.js';
import type { DataSource } from '../src/db/types.js';
import { RELEASE_SQL, ReleaseUnverifiedError, createReleaseWatcher, withinOneRelease } from '../src/release.js';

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

// SR-005: a failed confirmation never certifies a read with the release seen earlier.
test('a timeout at the final confirmation leaves the read unverified, not certified', async () => {
  const errors: unknown[] = [];
  const db = fakeDb(['A', new Error('timeout')]);
  const watcher = createReleaseWatcher({ db, cache: createCache({ ttlMs: 0 }), intervalMs: 60_000, onError: (e) => errors.push(e) });
  const mixed = async () => ['simulated A', 'simulated B']; // a publish went unseen during the read
  await assert.rejects(withinOneRelease(watcher, mixed), (err: unknown) => {
    assert.ok(err instanceof ReleaseUnverifiedError);
    assert.match(String((err as Error).cause), /timeout/);
    return true;
  });
  assert.equal(errors.length, 1);
  assert.equal(watcher.current(), 'A'); // the last known release is kept for the cache, but certifies nothing
});

test('a failed first confirmation does not run the read', async () => {
  const db = fakeDb([new Error('timeout'), 'A']);
  const watcher = createReleaseWatcher({ db, cache: createCache({ ttlMs: 0 }), intervalMs: 60_000 });
  let reads = 0;
  await assert.rejects(withinOneRelease(watcher, async () => ++reads), ReleaseUnverifiedError);
  assert.equal(reads, 0);
});

test('confirm returns what its own query saw, never an earlier observation', async () => {
  const db = fakeDb(['A', new Error('timeout'), 'B']);
  const watcher = createReleaseWatcher({ db, cache: createCache({ ttlMs: 0 }), intervalMs: 60_000 });
  assert.equal(await watcher.confirm(), 'A');
  await assert.rejects(watcher.confirm(), ReleaseUnverifiedError);
  assert.equal(await watcher.confirm(), 'B');
  // Successful confirmations either side of a read still certify it.
  const ok = await withinOneRelease(createReleaseWatcher({ db: fakeDb(['C']), cache: createCache({ ttlMs: 0 }), intervalMs: 60_000 }),
    async () => 'value');
  assert.deepEqual(ok, { value: 'value', release: 'C' });
});
