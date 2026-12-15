import type { Cache } from './cache.js';
import type { DataSource } from './db/types.js';

export const RELEASE_SQL = 'SELECT RELEASE_ID FROM GOLD.RELEASE';

export interface ReleaseWatcher {
  /**
   * Checks GOLD.RELEASE and clears the cache when the release changes.  By default at most
   * once per interval; with `maxAgeMs`, whenever the last check is older than that (used
   * before every query that reaches the database).
   */
  refresh(options?: { maxAgeMs?: number }): Promise<void>;
  /** The live release id as last observed, or null before the first successful check. */
  current(): string | null;
}

/**
 * Keeps the API's response cache consistent with the published GOLD release.
 *
 * GOLD is replaced by an atomic schema swap, and each release carries an id in
 * GOLD.RELEASE.  The API reads that id (a one-row query, usually answered by Snowflake's
 * result cache) and clears its cache as soon as the id changes:
 *   - before any query that reaches the database (at most once a second; see
 *     releaseAwareSource), so fresh data is never paired with cached data from an older release;
 *   - otherwise at most once per interval, which bounds how long requests answered
 *     entirely from cache can lag a publish.
 * Cache keys also carry the release id (see createRepository), so an entry from an older
 * release cannot be served once a new release is known.  A failed check keeps the
 * current cache and is retried next time.
 */
export function createReleaseWatcher({
  db,
  cache,
  intervalMs,
  now = Date.now,
  onError = () => undefined,
}: {
  db: DataSource;
  cache: Cache;
  intervalMs: number;
  now?: () => number;
  onError?: (err: unknown) => void;
}): ReleaseWatcher {
  let release: string | null = null;
  let checkedAt = Number.NEGATIVE_INFINITY;
  let inFlight: Promise<void> | null = null;

  async function check(): Promise<void> {
    try {
      const rows = await db.query<{ releaseId: string }>(RELEASE_SQL);
      const latest = rows[0]?.releaseId ?? null;
      if (latest !== release) {
        if (release !== null) cache.clear(); // a new release went live: drop responses from the old one
        release = latest;
      }
    } catch (err) {
      onError(err);
    }
  }

  return {
    refresh({ maxAgeMs = intervalMs } = {}) {
      if (inFlight) return inFlight;
      if (now() - checkedAt < maxAgeMs) return Promise.resolve();
      checkedAt = now();
      inFlight = check().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    current: () => release,
  };
}

/** Confirm the live release before a query reaches the database: at most once a second. */
export const QUERY_RELEASE_MAX_AGE_MS = 1000;

/**
 * Wraps a data source so that every query that actually reaches the database (a cache miss
 * or an uncached query) first confirms the live release.  If a new release went live, the
 * cache is cleared before the query runs, so the response cannot mix releases.
 */
export function releaseAwareSource(inner: DataSource, watcher: ReleaseWatcher): DataSource {
  return {
    name: inner.name,
    async query<T>(sql: string, binds?: (string | number)[]): Promise<T[]> {
      if (sql !== RELEASE_SQL) await watcher.refresh({ maxAgeMs: QUERY_RELEASE_MAX_AGE_MS });
      return inner.query<T>(sql, binds);
    },
    close: () => inner.close(),
  };
}
