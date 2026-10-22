import type { DiffObjectKind, TableChange } from '@suite/contracts';

import type { CompareContext } from './context';
import type { DraftItem, Step, TablePart } from './plan';

// Building blocks for the items under a table (WP 5.12 §2.3): each is a part of the table, with the TableChanges
// that apply it and the step they run in.

export type Change = DraftItem['change'];

export const child = (
  kind: DiffObjectKind,
  change: Change,
  name: string,
  ddl: [string | null, string | null],
  parts: TablePart[],
  extra: Partial<Pick<DraftItem, 'destructive' | 'failure'>> = {},
): DraftItem => ({
  kind,
  change,
  name,
  sourceDdl: ddl[0],
  targetDdl: ddl[1],
  destructive: extra.destructive ?? false,
  plan: { type: 'tableChild', parts },
  warnings: [],
  failure: extra.failure ?? null,
  children: [],
});

export const part = (step: Step, change: TableChange): TablePart => ({ step, change });

/** Where a foreign key change runs: on its own, or in the table's one ALTER where the engine rebuilds. */
export const keyStep = (ctx: CompareContext, step: 'drop' | 'add'): Step =>
  ctx.rules.inlineForeignKeys ? 'alter' : step;

export const generatedFailure = (table: string, column: string): string =>
  `Generated columns can't be scripted yet: ${table}.${column}.`;

export const sameList = (a: readonly string[] | null, b: readonly string[] | null): boolean =>
  JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
