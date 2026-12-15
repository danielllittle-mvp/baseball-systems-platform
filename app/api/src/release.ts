import type { Cache } from './cache.js';
import type { DataSource } from './db/types.js';

export const RELEASE_SQL = 'SELECT RELEASE_ID FROM GOLD.RELEASE';

export interface ReleaseWatcher {
  /** Checks GOLD.RELEASE at most once per interval; clears the cache when the release changes. */
  refresh(): Promise<void>;
  /** The live release id as last observed, or null before the first successful check. */
  current(): string | null;
}

/**
 * Keeps the API's response cache consistent with the published GOLD release.
 *
 * GOLD is replaced by an atomic schema swap, and each release carries an id in
 * GOLD.RELEASE.  The API reads that id at most once per interval (a one-row query,
 * usually answered by Snowflake's result cache) and clears its cache as soon as the
 * id changes, so cached responses never outlive the release they came from by more
 * than one interval.  A failed check keeps the current cache and is retried next time.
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
    refresh() {
      if (inFlight) return inFlight;
      if (now() - checkedAt < intervalMs) return Promise.resolve();
      checkedAt = now();
      inFlight = check().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    current: () => release,
  };
}
