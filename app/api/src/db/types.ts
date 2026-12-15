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

/** Classifies a driver failure: before a connection was acquired, or a network error, means unavailable. */
export function isUnavailable(err: unknown, connectionAcquired: boolean): boolean {
  if (!connectionAcquired) return true;
  return (err as { name?: string } | null)?.name === 'NetworkError';
}
