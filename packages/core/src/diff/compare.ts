import type { DiffItem, DiffOptions, TableStructure } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { comparable, compareContext, moved, renamesFor, sameText, type CompareContext } from './context';
import { definitionOf } from './definitions';
import { createTableText } from './display';
import type { EnumUse } from './engines/postgres';
import type { EnumObject, ScopeModel, TextObject } from './model';
import { byName, itemsFor, pair, type DraftItem, type PlannedChange } from './plan';
import { retarget } from './retarget';
import { compareTable, triggerItems } from './table-compare';
import { foreignKeyItems } from './table-keys';

// compareModels (WP 5.12 §2.3): matches two scope models by kind and name (the user's renames first) and returns one
// DiffItem per difference, ids i1…iN in a stable order (tables with their parts right after them, then views,
// routines, sequences and enums), each with the PlannedChange the script is built from.

export interface Comparison {
  items: DiffItem[];
  planned: Map<string, PlannedChange>;
  warnings: string[];
}

const draft = (
  fields: Omit<DraftItem, 'warnings' | 'failure' | 'children'> & Partial<DraftItem>,
): DraftItem => ({
  warnings: [],
  failure: null,
  children: [],
  ...fields,
});

const tableName = (t: TableStructure) => t.ref.name;

async function addedTable(ctx: CompareContext, S: TableStructure): Promise<DraftItem> {
  const inline = ctx.rules.inlineForeignKeys;
  const table = definitionOf(ctx, S, 'source', inline);
  const generated = S.columns.filter((c) => c.generated !== null).map((c) => c.name);
  const text = await createTableText(ctx.dialect, table);
  const children = [
    // Where the engine can add a key later, keys are items of their own, added once every table exists.
    ...(!inline && ctx.kinds.has('foreignKey') ? foreignKeyItems(ctx, S, null) : []),
    ...(ctx.kinds.has('trigger') ? triggerItems(ctx, S.ref.name, null) : []),
  ];
  return draft({
    kind: 'table',
    change: 'added',
    name: S.ref.name,
    sourceDdl: text,
    targetDdl: null,
    destructive: false,
    plan: { type: 'createTable', table },
    failure:
      generated.length > 0
        ? `Generated columns can't be scripted yet: ${generated.map((c) => `${S.ref.name}.${c}`).join(', ')}.`
        : text === null
          ? `The target can't create the table ${S.ref.name} as the source defines it.`
          : null,
    children,
  });
}

async function tables(ctx: CompareContext): Promise<DraftItem[]> {
  const { added, removed, both } = pair(
    ctx.source.tables,
    ctx.target.tables,
    tableName,
    tableName,
    renamesFor(ctx, 'table', null),
  );
  const items: DraftItem[] = [];
  if (ctx.kinds.has('table')) {
    for (const S of added) items.push(await addedTable(ctx, S));
    for (const T of removed)
      items.push(
        draft({
          kind: 'table',
          change: 'removed',
          name: T.ref.name,
          sourceDdl: null,
          targetDdl: await createTableText(ctx.dialect, definitionOf(ctx, T, 'target', true)),
          destructive: true,
          plan: { type: 'dropTable', table: T },
        }),
      );
  }
  for (const [S, T] of both) {
    const { children, parts, warnings } = compareTable(ctx, S, T);
    const renameTo = S.ref.name === T.ref.name ? null : S.ref.name;
    if (renameTo === null && children.length === 0 && parts.length === 0 && warnings.length === 0) continue;
    items.push(
      draft({
        kind: 'table',
        change: 'changed',
        name: S.ref.name,
        sourceDdl: await createTableText(ctx.dialect, definitionOf(ctx, S, 'source', true)),
        targetDdl: await createTableText(ctx.dialect, definitionOf(ctx, T, 'target', true)),
        destructive: false,
        plan: { type: 'alterTable', table: T, renameTo, parts },
        warnings,
        children,
      }),
    );
  }
  return items.sort(byName);
}

/** Text DDL as compared and scripted: without its owner clause when owners are ignored. */
const ownDdl = (ctx: CompareContext, ddl: string): string =>
  ctx.options.ignoreOwner ? ctx.rules.stripOwner(ddl) : ddl;

const textKey = (o: TextObject) =>
  o.ref.signature === undefined ? o.ref.name : `${o.ref.name}(${o.ref.signature})`;

function texts(
  ctx: CompareContext,
  kind: 'view' | 'routine' | 'sequence',
  sources: TextObject[],
  targets: TextObject[],
): DraftItem[] {
  if (!ctx.kinds.has(kind)) return [];
  const paired = pair(sources, targets, textKey, textKey);
  const source = (s: TextObject): { object: TextObject; warnings: string[] } => {
    const out = retarget(ownDdl(ctx, s.ddl), ctx.from, ctx.to, ctx.sql);
    return {
      object: { ...s, ddl: out.sql },
      warnings: out.bodyMentions
        ? [
            `The body of ${kind} ${s.ref.name} still names ${ctx.from ?? ''}; names inside bodies aren't rewritten.`,
          ]
        : [],
    };
  };
  const item = (change: DraftItem['change'], s: TextObject | null, t: TextObject | null): DraftItem => {
    const moved = s === null ? null : source(s);
    // A sequence dropped or recreated loses its current value, a materialized view its rows.
    const recreated = (kind === 'sequence' || t?.ref.kind === 'materializedView') && change !== 'added';
    return draft({
      kind,
      change,
      name: s !== null ? textKey(s) : t !== null ? textKey(t) : '',
      sourceDdl: moved?.object.ddl ?? null,
      targetDdl: t?.ddl ?? null,
      destructive: recreated,
      plan: { type: 'text', source: moved?.object ?? null, target: t },
      warnings: [
        ...(moved?.warnings ?? []),
        ...(kind === 'sequence' && change === 'changed'
          ? [`Recreating sequence ${t?.ref.name ?? ''} resets its current value.`]
          : []),
      ],
    });
  };
  return itemsFor(paired, (s, t) => !sameText(ctx, ownDdl(ctx, s.ddl), ownDdl(ctx, t.ddl)), item);
}

/** The target's columns of an enum's type, for the type swap. */
function enumUses(ctx: CompareContext, type: EnumObject): EnumUse[] {
  return ctx.target.tables.flatMap((table) =>
    table.columns
      .filter((c) => comparable(ctx, c.dataType, 'target').replace(/^"(.*)"$/, '$1') === type.ref.name)
      .map((c) => ({ table: table.ref, column: c.name, default: c.default })),
  );
}

function enums(ctx: CompareContext): DraftItem[] {
  if (!ctx.kinds.has('enum')) return [];
  const key = (e: EnumObject) => e.ref.name;
  const paired = pair(ctx.source.enums, ctx.target.enums, key, key);
  const item = (change: DraftItem['change'], s: EnumObject | null, t: EnumObject | null): DraftItem => {
    const source = s === null ? null : { ...s, ddl: moved(ctx, s.ddl, 'source') };
    const lost = t !== null && t.values.some((value) => !(s?.values.includes(value) ?? false));
    return draft({
      kind: 'enum',
      change,
      name: (s ?? t)?.ref.name ?? '',
      sourceDdl: source?.ddl ?? null,
      targetDdl: t?.ddl ?? null,
      destructive: lost,
      plan: { type: 'enum', source, target: t, uses: t === null ? [] : enumUses(ctx, t) },
    });
  };
  return itemsFor(paired, (s, t) => JSON.stringify(s.values) !== JSON.stringify(t.values), item);
}

export async function compareModels(
  source: ScopeModel,
  target: ScopeModel,
  options: DiffOptions,
  dialect: Dialect,
): Promise<Comparison> {
  const ctx = compareContext(source, target, options, dialect);
  const drafts = [
    ...(await tables(ctx)),
    ...texts(ctx, 'view', source.views, target.views),
    ...texts(ctx, 'routine', source.routines, target.routines),
    ...texts(ctx, 'sequence', source.sequences, target.sequences),
    ...enums(ctx),
  ];
  const items: DiffItem[] = [];
  const planned = new Map<string, PlannedChange>();
  const number = (d: DraftItem, parentId: string | null): void => {
    const { plan, warnings, failure, children, ...fields } = d;
    const item: DiffItem = { id: `i${items.length + 1}`, parentId, ...fields };
    items.push(item);
    planned.set(item.id, { item, plan, warnings, failure });
    for (const c of children) number(c, item.id);
  };
  for (const d of drafts) number(d, null);
  return { items, planned, warnings: [...new Set([...source.warnings, ...target.warnings])] };
}
