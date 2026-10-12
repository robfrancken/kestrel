/** Runs one SQL statement and returns its rows (none for a statement without a result). */
export type QueryFn = (sql: string) => Promise<unknown[][]>;
