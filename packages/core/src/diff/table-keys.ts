import type { TableStructure } from '@suite/contracts';

import { comparable, renamesFor, sameText, type CompareContext } from './context';
import {
  checkDefinition,
  checksOf,
  foreignKeyDefinition,
  indexDefinition,
  indexesOf,
  referencedSchema,
  uniqueDefinition,
} from './definitions';
import { checkText, foreignKeyText, indexText, primaryKeyText, uniqueText } from './display';
import { byName, pair, type DraftItem } from './plan';
import { child, keyStep, part, sameList, type Change } from './table-items';

// A table's indexes, constraints (primary key, uniques, checks) and foreign keys (WP 5.12 §2.3). Unnamed uniques and
// checks, and those the engine named itself, pair by what they say.

export function indexItems(ctx: CompareContext, S: TableStructure, T: TableStructure): DraftItem[] {
  const table = S.ref.name;
  const { added, removed, both } = pair(
    indexesOf(S),
    indexesOf(T),
    (i) => i.name,
    (i) => i.name,
    renamesFor(ctx, 'index', table),
  );
  const def = (index: (typeof added)[number], side: 'source' | 'target') => indexDefinition(ctx, index, side);
  const text = (index: (typeof added)[number], side: 'source' | 'target') =>
    indexText(ctx.dialect, table, def(index, side));
  const items: DraftItem[] = [
    ...added.map((s) =>
      child(
        'index',
        'added',
        s.name,
        [text(s, 'source'), null],
        [part('alter', { kind: 'addIndex', index: def(s, 'source') })],
      ),
    ),
    ...removed.map((t) =>
      child(
        'index',
        'removed',
        t.name,
        [null, text(t, 'target')],
        [part('alter', { kind: 'dropIndex', name: t.name })],
      ),
    ),
  ];
  for (const [s, t] of both) {
    const columns = (index: typeof s, side: 'source' | 'target') =>
      index.columns.map((c) => `${c.name ?? comparable(ctx, c.expression ?? '', side)} ${c.order ?? 'asc'}`);
    const same =
      s.name === t.name &&
      sameList(columns(s, 'source'), columns(t, 'target')) &&
      s.unique === t.unique &&
      (s.method ?? '').toLowerCase() === (t.method ?? '').toLowerCase() &&
      (s.where === null ? t.where === null : t.where !== null && sameText(ctx, s.where, t.where));
    if (!same)
      items.push(
        child(
          'index',
          'changed',
          s.name,
          [text(s, 'source'), text(t, 'target')],
          [
            part('alter', { kind: 'dropIndex', name: t.name }),
            part('alter', { kind: 'addIndex', index: def(s, 'source') }),
          ],
        ),
      );
  }
  return items.sort(byName);
}

const PRIMARY_KEY = 'primary key';

export function constraintItems(ctx: CompareContext, S: TableStructure, T: TableStructure): DraftItem[] {
  const table = S.ref.name;
  const items: DraftItem[] = [];
  const renames = renamesFor(ctx, 'constraint', table);

  // The column renames, backwards: the target's primary key in the source's names.
  const columnRenames = new Map([...renamesFor(ctx, 'column', table)].map(([s, t]) => [t, s]));
  const targetKey = T.primaryKey?.map((c) => columnRenames.get(c) ?? c) ?? null;
  if (!sameList(S.primaryKey, targetKey)) {
    const change: Change =
      (S.primaryKey ?? []).length === 0 ? 'removed' : (T.primaryKey ?? []).length === 0 ? 'added' : 'changed';
    const text = (columns: string[] | null) =>
      columns && columns.length > 0 ? primaryKeyText(ctx.dialect, columns) : null;
    items.push(
      child(
        'constraint',
        change,
        PRIMARY_KEY,
        [text(S.primaryKey), text(T.primaryKey)],
        [
          part('alter', {
            kind: 'setPrimaryKey',
            columns: S.primaryKey !== null && S.primaryKey.length > 0 ? S.primaryKey : null,
          }),
        ],
      ),
    );
  }

  // Unnamed (or engine-named) uniques and checks pair by what they say.
  const uniqueKey = (u: (typeof S.uniques)[number]) =>
    uniqueDefinition(u).name ?? `UNIQUE (${u.columns.join(', ')})`;
  const uniques = pair(S.uniques, T.uniques, uniqueKey, uniqueKey, renames);
  for (const s of uniques.added)
    items.push(
      child(
        'constraint',
        'added',
        uniqueKey(s),
        [uniqueText(ctx.dialect, uniqueDefinition(s)), null],
        [part('alter', { kind: 'addUnique', ...uniqueDefinition(s) })],
      ),
    );
  for (const t of uniques.removed)
    items.push(
      child(
        'constraint',
        'removed',
        uniqueKey(t),
        [null, uniqueText(ctx.dialect, uniqueDefinition(t))],
        [part('alter', { kind: 'dropUnique', name: t.name })],
      ),
    );
  for (const [s, t] of uniques.both)
    if (!sameList(s.columns, t.columns))
      items.push(
        child(
          'constraint',
          'changed',
          uniqueKey(s),
          [uniqueText(ctx.dialect, uniqueDefinition(s)), uniqueText(ctx.dialect, uniqueDefinition(t))],
          [
            part('alter', { kind: 'dropUnique', name: t.name }),
            part('alter', { kind: 'addUnique', ...uniqueDefinition(s) }),
          ],
        ),
      );

  const checkKey = (side: 'source' | 'target') => (c: (typeof S.checks)[number]) =>
    checkDefinition(ctx, c, 'target').name ?? `CHECK (${comparable(ctx, c.expression, side)})`;
  const checks = pair(checksOf(ctx, S), checksOf(ctx, T), checkKey('source'), checkKey('target'), renames);
  const checkDdl = (c: (typeof S.checks)[number], side: 'source' | 'target') =>
    checkText(ctx.dialect, checkDefinition(ctx, c, side));
  for (const s of checks.added)
    items.push(
      child(
        'constraint',
        'added',
        checkKey('source')(s),
        [checkDdl(s, 'source'), null],
        [part('alter', { kind: 'addCheck', ...checkDefinition(ctx, s, 'source') })],
      ),
    );
  for (const t of checks.removed)
    items.push(
      child(
        'constraint',
        'removed',
        checkKey('target')(t),
        [null, checkDdl(t, 'target')],
        [part('alter', { kind: 'dropCheck', name: t.name })],
      ),
    );
  for (const [s, t] of checks.both)
    if (!sameText(ctx, s.expression, t.expression))
      items.push(
        child(
          'constraint',
          'changed',
          checkKey('source')(s),
          [checkDdl(s, 'source'), checkDdl(t, 'target')],
          [
            part('alter', { kind: 'dropCheck', name: t.name }),
            part('alter', { kind: 'addCheck', ...checkDefinition(ctx, s, 'source') }),
          ],
        ),
      );
  return items.sort(byName);
}

export function foreignKeyItems(
  ctx: CompareContext,
  S: TableStructure,
  T: TableStructure | null,
): DraftItem[] {
  const table = S.ref.name;
  const { added, removed, both } = pair(
    S.foreignKeys,
    T?.foreignKeys ?? [],
    (k) => k.name,
    (k) => k.name,
    renamesFor(ctx, 'foreignKey', table),
  );
  const text = (fk: (typeof added)[number], side: 'source' | 'target') =>
    foreignKeyText(ctx.dialect, foreignKeyDefinition(ctx, fk, side));
  const add = (fk: (typeof added)[number]) =>
    part(keyStep(ctx, 'add'), { kind: 'addForeignKey', foreignKey: foreignKeyDefinition(ctx, fk, 'source') });
  const drop = (fk: (typeof added)[number]) =>
    part(keyStep(ctx, 'drop'), { kind: 'dropForeignKey', name: fk.name });
  const items: DraftItem[] = [
    ...added.map((s) => child('foreignKey', 'added', s.name, [text(s, 'source'), null], [add(s)])),
    ...removed.map((t) => child('foreignKey', 'removed', t.name, [null, text(t, 'target')], [drop(t)])),
  ];
  for (const [s, t] of both) {
    const same =
      s.name === t.name &&
      sameList(s.columns, t.columns) &&
      s.referencedTable === t.referencedTable &&
      sameList(s.referencedColumns, t.referencedColumns) &&
      s.onUpdate === t.onUpdate &&
      s.onDelete === t.onDelete &&
      referencedSchema(ctx, s, 'source') === (t.referencedSchema ?? ctx.to);
    if (!same)
      items.push(
        child('foreignKey', 'changed', s.name, [text(s, 'source'), text(t, 'target')], [drop(t), add(s)]),
      );
  }
  return items.sort(byName);
}
