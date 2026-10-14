import type { ForeignKeyLookup } from '../../shell/types';

// The other foreign keys a column is in (database 1.x §3.4), besides the narrowest one its picker fills. Only the
// lookup's owner knows the table, so it registers them here and row detail, which only sees `ActiveRow`, reads them.

const others = new WeakMap<ForeignKeyLookup, (columnKey: string) => readonly string[]>();

/** Called by the owner of `lookup`: the constraint names of the other keys each column is in. */
export function setOtherKeys(lookup: ForeignKeyLookup, of: (columnKey: string) => readonly string[]): void {
  others.set(lookup, of);
}

/** The constraint names of the other keys `columnKey` is in; [] when the owner registered none. */
export const otherKeys = (lookup: ForeignKeyLookup, columnKey: string): readonly string[] =>
  others.get(lookup)?.(columnKey) ?? [];
