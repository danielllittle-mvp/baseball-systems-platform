export type Row = Record<string, unknown>;

/** A read-only SQL data source.  Production uses Snowflake GOLD; tests can replay recorded results. */
export interface DataSource {
  readonly name: string;
  query<T = Row>(sql: string, binds?: (string | number)[]): Promise<T[]>;
  close(): Promise<void>;
}
