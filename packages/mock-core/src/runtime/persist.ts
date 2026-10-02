// In browser mode the mock keeps history, saved queries, workspace, drafts, uiState and settings in localStorage, so
// a reload keeps them (WP 0.2 item 7). Anything unreadable is ignored and replaced by the defaults.

/** The part of the Web Storage API the mock uses. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** A zod schema from @freetable/contracts, described structurally so this package needs no zod import. */
export interface Validator<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

export interface Persistence {
  load<T>(name: string, schema: Validator<T>): T | undefined;
  save(name: string, value: unknown): void;
}

/** Reads and writes `freetable.mock.v1.<scenario>.<name>`; with no storage, does nothing. */
export function createPersistence(storage: StorageLike | null, scenario: string): Persistence {
  const key = (name: string): string => `freetable.mock.v1.${scenario}.${name}`;
  return {
    load(name, schema) {
      if (!storage) return undefined;
      try {
        const text = storage.getItem(key(name));
        if (text === null) return undefined;
        const parsed = schema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : undefined;
      } catch {
        return undefined;
      }
    },
    save(name, value) {
      try {
        storage?.setItem(key(name), JSON.stringify(value));
      } catch {
        // Storage full or blocked: the mock carries on in memory.
      }
    },
  };
}
