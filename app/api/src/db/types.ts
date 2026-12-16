export type Row = Record<string, unknown>;

/** A read-only SQL data source.  Production uses Snowflake GOLD; tests can replay recorded results. */
export interface DataSource {
  readonly name: string;
  query<T = Row>(sql: string, binds?: (string | number)[]): Promise<T[]>;
  close(): Promise<void>;
}

/**
 * The data warehouse could not be reached (no connection could be established, or the
 * network failed).  The API answers 503 with a retry hint instead of a generic 500.
 */
export class DataUnavailableError extends Error {
  constructor(cause: unknown) {
    super('The data warehouse is temporarily unavailable.  Try again in a few minutes.', { cause });
    this.name = 'DataUnavailableError';
  }
}

/**
 * A GOLD table the query needs is not in the published release yet: a table added by a new
 * feature exists only after the next pipeline run.  The API answers 503 with the code
 * `not_published`, so the page can say so instead of showing a generic error.
 */
export class NotPublishedError extends Error {
  readonly code = 'not_published';
  constructor(cause: unknown) {
    super('This data will appear after the next data refresh.', { cause });
    this.name = 'NotPublishedError';
  }
}

/** Snowflake's "object does not exist or not authorized" (error 002003, SQLSTATE 42S02). */
export function isMissingObject(err: unknown): boolean {
  const e = err as { code?: unknown; sqlState?: unknown; message?: unknown } | null;
  return String(e?.code) === '2003' || String(e?.code) === '002003' || e?.sqlState === '42S02'
    || /does not exist or not authorized/i.test(String(e?.message ?? ''));
}

/** Classifies a driver failure: before a connection was acquired, or a network error, means unavailable. */
export function isUnavailable(err: unknown, connectionAcquired: boolean): boolean {
  if (!connectionAcquired) return true;
  return (err as { name?: string } | null)?.name === 'NetworkError';
}
