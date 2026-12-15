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
  /**
   * Check GOLD.RELEASE now (no caching of the check) and return the live release id.  The id
   * returned always comes from a query that succeeded in this call; if the check fails, this
   * throws ReleaseUnverifiedError rather than returning the release last observed (SR-005).
   */
  confirm(): Promise<string | null>;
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
 * release cannot be served once a new release is known.  A failed background check keeps
 * the current cache and is retried next time; a failed confirmation is an error (SR-005).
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

  async function readRelease(): Promise<string | null> {
    const rows = await db.query<{ releaseId: string }>(RELEASE_SQL);
    const latest = rows[0]?.releaseId ?? null;
    if (latest !== release) {
      if (release !== null) cache.clear(); // a new release went live: drop responses from the old one
      release = latest;
    }
    return latest;
  }

  /** Background check: best effort, so a failure keeps the last known release and cache. */
  async function check(): Promise<void> {
    try {
      await readRelease();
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
    async confirm() {
      if (inFlight) await inFlight;
      checkedAt = now();
      try {
        // The result of this query, never the release last observed: a failed confirmation must
        // not certify a read against metadata kept from an earlier check (SR-005).
        return await readRelease();
      } catch (err) {
        onError(err);
        throw new ReleaseUnverifiedError(err);
      }
    },
  };
}

/** GOLD was republished more than once while one request was being answered. */
export class ReleaseChangedError extends Error {
  constructor() {
    super('The data was republished while this request was answered.  Try again.');
    this.name = 'ReleaseChangedError';
  }
}

/** The live release could not be confirmed, so a read cannot be shown to come from one release. */
export class ReleaseUnverifiedError extends Error {
  constructor(cause: unknown) {
    super('The data release could not be confirmed.  Try again.', { cause });
    this.name = 'ReleaseUnverifiedError';
  }
}

/**
 * Runs a read that issues several queries (a player profile with career totals, a team
 * roster with its leaders) so that every part comes from one GOLD release.
 *
 * The live release is confirmed immediately before and after the read.  If both checks name
 * the same release, every query ran while that release was live, because a publish is one
 * atomic swap.  If a publish happened in between, the cache has already been cleared and the
 * read is repeated, once; a second publish during the retry is reported rather than mixed.
 * The release returned is the one the whole response came from.
 *
 * Both checks must succeed (SR-005).  If either fails, the read is unverified: it might span
 * a publish that went unseen, so ReleaseUnverifiedError is raised and nothing is returned.
 */
export async function withinOneRelease<T>(
  watcher: ReleaseWatcher,
  read: () => Promise<T>,
  attempts = 2,
): Promise<{ value: T; release: string | null }> {
  for (let attempt = 1; ; attempt += 1) {
    const before = await watcher.confirm();
    const value = await read();
    const after = await watcher.confirm();
    if (before === after) return { value, release: after };
    if (attempt >= attempts) throw new ReleaseChangedError();
  }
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
