import { suiteError, type ExplainNode, type ObjectRef } from '@suite/contracts';
import { resolveSources } from '@suite/sql-tools';

import type { Flavor } from '../flavor';

// What the MySQL and MariaDB plan normalisers share (WP 5.9 plan, Task D2). The plan text comes from the server, so
// none of it is trusted: numbers are checked, `extra` takes only scalars and is built with Object.fromEntries (a
// `__proto__` key stays data), and trees are built with a stack, never by recursion.

export type Json = Record<string, unknown>;
export type Scalar = string | number | boolean | null;

/** The tables the statement's aliases stand for, by folded alias: a plan names a table by its alias. */
export type Aliases = ReadonlyMap<string, string | null>;

// Never quotes the server's text: a plan holds the statement's literals.
export const notAPlan = (): Error =>
  suiteError('INTERNAL', 'The server answered EXPLAIN with something that is not a plan');

export const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const own = (json: Json, key: string): unknown => (Object.hasOwn(json, key) ? json[key] : undefined);

/** A count, cost or time: a finite number ≥ 0, or such a number as text ('100.00', '1e+06'); else null. */
export function count(value: unknown): number | null {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** A value `extra` keeps: a scalar, or a list of scalars joined. Objects and nested lists are left out. */
export function scalar(value: unknown): Scalar | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value) && value.every((item) => ['string', 'number', 'boolean'].includes(typeof item)))
    return value.join(', ');
  return undefined;
}

/** Scalar entries as `extra` holds them, built with Object.fromEntries so a `__proto__` key stays data. */
export function scalarEntries(entries: [string, unknown][]): ExplainNode['extra'] {
  return Object.fromEntries(
    entries.flatMap(([key, value]) => {
      const kept = scalar(value);
      return kept === undefined ? [] : [[key, kept] as const];
    }),
  );
}

const fold = (name: string): string => name.toLowerCase();

export function aliasTables(sql: string, flavor: Flavor): Aliases {
  const aliases = new Map<string, string | null>();
  for (const { schema, table, alias } of resolveSources(sql, flavor)) {
    if (alias === null) continue;
    const key = fold(alias);
    const name = schema === null ? table : `${schema}.${table}`;
    aliases.set(key, aliases.has(key) && aliases.get(key) !== name ? null : name);
  }
  return aliases;
}

/**
 * The table a plan names: its alias resolved, `db.table` split. The server's own tables (`<temporary>`,
 * `<derived2>`, `<union1,2>`) and an alias given to two tables are none.
 */
export function relationOf(shown: string | null, aliases: Aliases): ObjectRef | null {
  if (shown === null || shown === '' || shown.startsWith('<')) return null;
  const aliased = aliases.get(fold(shown));
  if (aliased === null) return null;
  const name = aliased ?? shown;
  const dot = name.indexOf('.');
  return {
    connectionId: '',
    database: dot < 0 ? null : name.slice(0, dot),
    schema: null,
    name: dot < 0 ? name : name.slice(dot + 1),
    kind: 'table',
  };
}

/** A node with nothing known yet. */
export const blankNode = (id: string, type: string): ExplainNode => ({
  id,
  type,
  relation: null,
  detail: null,
  estimatedRows: null,
  actualRows: null,
  loops: null,
  startupCost: null,
  totalCost: null,
  actualTimeMs: null,
  buffers: null,
  spilled: null,
  fullScan: false,
  extra: {},
  children: [],
});
