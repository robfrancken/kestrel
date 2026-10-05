import type Database from 'better-sqlite3';

/** What every repository module gets from createSqliteStore. */
export interface RepoContext {
  db: Database.Database;
  /** ISO timestamp source; tests pin it. */
  now: () => string;
  /** Id source for history entries and known hosts. */
  newId: () => string;
  /** Throws once the store is closed. */
  open: () => void;
}

/** JSON column helpers: rows the core reads and writes whole are stored as JSON text. */
export const toJson = (value: unknown): string => JSON.stringify(value ?? null);
export const fromJson = <T>(text: string): T => JSON.parse(text) as T;
