import type { TableStructure } from '@suite/contracts';

import { moved, renamesFor, sameText, type CompareContext } from './context';
import type { TriggerObject } from './model';
import { itemsFor, pair, type DraftItem, type TablePart } from './plan';
import { columnItems } from './table-columns';
import { part, sameList, type Change } from './table-items';
import { constraintItems, foreignKeyItems, indexItems } from './table-keys';

// One table both sides have (WP 5.12 §2.3): its columns, indexes, constraints, foreign keys and triggers, each
// difference an item under the table, and the table-level differences (comment, owner, tablespace, column order).

/** A trigger's DDL as compared and scripted: without its owner clause when owners are ignored. */
export const triggerDdl = (ctx: CompareContext, ddl: string): string =>
  ctx.options.ignoreOwner ? ctx.rules.stripOwner(ddl) : ddl;

export function triggerItems(
  ctx: CompareContext,
  sourceTable: string,
  targetTable: string | null,
): DraftItem[] {
  const sources = ctx.source.triggers.filter((t) => t.table === sourceTable);
  const targets = targetTable === null ? [] : ctx.target.triggers.filter((t) => t.table === targetTable);
  const paired = pair(
    sources,
    targets,
    (t) => t.ref.name,
    (t) => t.ref.name,
    renamesFor(ctx, 'trigger', sourceTable),
  );
  const source = (t: TriggerObject) => ({ ...t, ddl: moved(ctx, triggerDdl(ctx, t.ddl), 'source') });
  const item = (change: Change, s: TriggerObject | null, t: TriggerObject | null): DraftItem => ({
    kind: 'trigger',
    change,
    name: (s ?? t)?.ref.name ?? '',
    sourceDdl: s === null ? null : source(s).ddl,
    targetDdl: t?.ddl ?? null,
    destructive: false,
    plan: { type: 'trigger', source: s === null ? null : source(s), target: t },
    warnings: [],
    failure: null,
    children: [],
  });
  return itemsFor(
    paired,
    (s, t) => s.ref.name !== t.ref.name || !sameText(ctx, triggerDdl(ctx, s.ddl), triggerDdl(ctx, t.ddl)),
    item,
  );
}

/** The items under a table both sides have, its own table-level parts, and what the script must say about it. */
export function compareTable(
  ctx: CompareContext,
  S: TableStructure,
  T: TableStructure,
): { children: DraftItem[]; parts: TablePart[]; warnings: string[] } {
  const { kinds, options, rules } = ctx;
  const name = S.ref.name;
  const children = [
    ...(kinds.has('column') ? columnItems(ctx, S, T) : []),
    ...(kinds.has('index') ? indexItems(ctx, S, T) : []),
    ...(kinds.has('constraint') ? constraintItems(ctx, S, T) : []),
    ...(kinds.has('foreignKey') ? foreignKeyItems(ctx, S, T) : []),
    ...(kinds.has('trigger') ? triggerItems(ctx, name, T.ref.name) : []),
  ];
  const parts: TablePart[] = [];
  const warnings: string[] = [];
  if (!options.ignoreComments && (S.comment ?? null) !== (T.comment ?? null))
    parts.push(part('alter', { kind: 'setComment', comment: S.comment }));
  const fact = (what: string, read: (t: TableStructure) => string | null) => {
    const [here, there] = [read(S), read(T)];
    if (here !== there)
      warnings.push(
        `The ${what} of ${name} differs (${here ?? 'none'} in the source, ${there ?? 'none'} in the target); the script doesn't change it.`,
      );
  };
  if (!options.ignoreOwner) fact('owner', (t) => rules.ownerOf(t));
  if (!options.ignoreTablespace) fact('tablespace', (t) => rules.tablespaceOf(t));
  if (kinds.has('column') && !options.ignoreColumnOrder) {
    const renames = renamesFor(ctx, 'column', name);
    const shared = new Set(T.columns.map((c) => c.name));
    const order = S.columns.map((c) => renames.get(c.name) ?? c.name).filter((c) => shared.has(c));
    const current = T.columns.map((c) => c.name).filter((c) => order.includes(c));
    if (!sameList(order, current))
      warnings.push(`The column order of ${name} differs; the script doesn't reorder columns.`);
  }
  return { children, parts, warnings };
}
