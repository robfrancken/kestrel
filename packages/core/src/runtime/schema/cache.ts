/**
 * How far an entry reaches, which decides what a refresh drops:
 * - `connection`: the database list; dropped only when the whole connection is refreshed.
 * - `index`: built from many scopes (the search index); dropped by every refresh.
 * - `database`: one database (its schema list, its types); dropped with that database or any schema in it.
 * - `schema`: one schema of one database (objects, tables, DDL, completion); dropped with it or its database.
 */
export type EntryLevel = 'connection' | 'index' | 'database' | 'schema';

/** What to drop: everything, one database, or one schema of one database. */
export type DropScope =
  { database?: undefined; schema?: undefined } | { database: string | null; schema?: string | null };

interface Entry {
  level: EntryLevel;
  database: string | null;
  schema: string | null;
  value: Promise<unknown>;
}

/**
 * The introspection cache of one open connection. Loads are shared while in flight; a failed load is forgotten so
 * the next call tries again. `generation` moves on with every drop, so derived data (the search index) can tell it
 * is stale.
 */
export class SchemaCache {
  private readonly entries = new Map<string, Entry>();
  private gen = 0;

  get generation(): number {
    return this.gen;
  }

  get<T>(
    key: string,
    scope: { level: EntryLevel; database: string | null; schema: string | null },
    load: () => Promise<T>,
  ): Promise<T> {
    const existing = this.entries.get(key);
    if (existing) return existing.value as Promise<T>;
    const value = load();
    const entry: Entry = { ...scope, value };
    this.entries.set(key, entry);
    value.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    return value;
  }

  /** Forgets one entry. */
  delete(key: string): void {
    this.entries.delete(key);
    this.gen += 1;
  }

  drop(scope: DropScope = {}): void {
    this.gen += 1;
    if (scope.database === undefined) {
      this.entries.clear();
      return;
    }
    const { database } = scope;
    const schema = scope.schema ?? null;
    for (const [key, entry] of this.entries) {
      const hit =
        entry.level === 'index' ||
        (entry.level !== 'connection' &&
          entry.database === database &&
          (schema === null || entry.level === 'database' || entry.schema === schema));
      if (hit) this.entries.delete(key);
    }
  }
}
