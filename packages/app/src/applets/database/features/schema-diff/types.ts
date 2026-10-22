import { DIFF_OBJECT_KINDS, type DiffOptions } from '@suite/contracts';

// The Schema diff tab's saved state (WP 5.12 §2.7): its two scopes and its options. A diff itself is never saved: a
// restored tab shows its pickers filled and no result.

export const SCHEMA_DIFF_TAB = 'schemaDiff';

/** One side as the pickers hold it: a connection, then its database and schema. */
export interface ScopeChoice {
  connectionId: string;
  database: string | null;
  schema: string | null;
}

export interface SchemaDiffPayload {
  source: ScopeChoice;
  /** Always the tab's own connection: an apply changes the target, so the tab lives in its tab set. */
  target: ScopeChoice;
  options: DiffOptions;
}

/** Every kind; whitespace, column order, owner and tablespace ignored; grants never compared yet (Q5). */
export const DEFAULT_OPTIONS: DiffOptions = {
  ignoreWhitespace: true,
  ignoreColumnOrder: true,
  ignoreComments: false,
  ignoreOwner: true,
  ignoreGrants: true,
  ignoreTablespace: true,
  kinds: [...DIFF_OBJECT_KINDS],
  renames: [],
};

/** The ignore options the popover offers, in its order. Grants stay ignored until they are compared (Q5). */
export const IGNORE_OPTIONS = [
  'ignoreWhitespace',
  'ignoreColumnOrder',
  'ignoreComments',
  'ignoreOwner',
  'ignoreTablespace',
] as const satisfies readonly (keyof DiffOptions)[];

export type ScriptFormat = 'sql' | 'laravel';
