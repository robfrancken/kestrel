// In browser mode the mock keeps history, saved queries, workspace, drafts, uiState, settings, Projects and Servers in
// localStorage, so a reload keeps them (WP 0.2 item 7). Anything unreadable is ignored and replaced by the defaults.

/** The part of the Web Storage API the mock uses. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** A zod schema from @suite/contracts, described structurally so this package needs no zod import. */
export interface Validator<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

export interface Persistence {
  load<T>(name: string, schema: Validator<T>): T | undefined;
  save(name: string, value: unknown): void;
}

/** Reads and writes `suite.mock.v1.<scenario>.<name>`; with no storage, does nothing. */
export function createPersistence(storage: StorageLike | null, scenario: string): Persistence {
  const key = (name: string): string => `suite.mock.v1.${scenario}.${name}`;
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

/** A validator for an object whose fields each have their own validator. */
export function objectOf<T>(fields: { [K in keyof T]: Validator<T[K]> }): Validator<T> {
  return {
    safeParse(value) {
      if (typeof value !== 'object' || value === null) return { success: false };
      const data: Partial<T> = {};
      for (const key of Object.keys(fields) as (keyof T)[]) {
        const parsed = fields[key].safeParse((value as Partial<Record<keyof T, unknown>>)[key]);
        if (!parsed.success) return { success: false };
        data[key] = parsed.data;
      }
      return { success: true, data: data as T };
    },
  };
}

/** A validator for an array of items. */
export function arrayOf<T>(item: Validator<T>): Validator<T[]> {
  return {
    safeParse(value) {
      if (!Array.isArray(value)) return { success: false };
      const data: T[] = [];
      for (const entry of value) {
        const parsed = item.safeParse(entry);
        if (!parsed.success) return { success: false };
        data.push(parsed.data);
      }
      return { success: true, data };
    },
  };
}

export const stringValue: Validator<string> = {
  safeParse: (value) => (typeof value === 'string' ? { success: true, data: value } : { success: false }),
};
