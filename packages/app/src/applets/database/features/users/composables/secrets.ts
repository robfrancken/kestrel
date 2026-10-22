// The tab's secret box (WP 5.11 plan §2.6): the passwords of its staged changes, kept in a plain Map inside a closure.
// It is never reactive, never part of the tab's payload, drafts or a store, and serialises to nothing but its size.
// A staged change holds an id into it; the password is read only when the operations go to the core.

export interface SecretBox {
  /** Keeps `value`, returning the id a staged change holds instead of it. */
  put(value: string): string;
  get(id: string): string | undefined;
  drop(id: string): void;
  clear(): void;
  readonly size: number;
}

export function createSecretBox(): SecretBox {
  const values = new Map<string, string>();
  return {
    put(value) {
      const id = crypto.randomUUID();
      values.set(id, value);
      return id;
    },
    get: (id) => values.get(id),
    drop: (id) => void values.delete(id),
    clear: () => values.clear(),
    get size() {
      return values.size;
    },
    // A box that ends up in JSON (a store dump, a log) shows how full it is, never what it holds.
    toJSON: () => ({ size: values.size }),
  } as SecretBox;
}
