import type { ColumnDef, TableStructure } from '@suite/contracts';

import { comparable, renamesFor, sameText, type CompareContext } from './context';
import { columnDefinition } from './definitions';
import { columnText } from './display';
import { narrows } from './narrowing';
import { byName, pair, type DraftItem } from './plan';
import { child, generatedFailure, part } from './table-items';

// A table's columns (WP 5.12 §2.3): added, dropped or altered, each an item under the table. A rename the user
// matched is an alter whose new definition carries the source's name.

function columnsDiffer(
  ctx: CompareContext,
  s: ColumnDef,
  S: TableStructure,
  t: ColumnDef,
  T: TableStructure,
) {
  const sourceType = comparable(ctx, ctx.rules.typeOf(s, S), 'source');
  const targetType = comparable(ctx, ctx.rules.typeOf(t, T), 'target');
  if (sourceType !== targetType || s.nullable !== t.nullable || s.autoIncrement !== t.autoIncrement)
    return true;
  // An auto-increment column's default is its own sequence.
  if (!(s.autoIncrement && t.autoIncrement)) {
    if ((s.default === null) !== (t.default === null)) return true;
    if (s.default !== null && t.default !== null && !sameText(ctx, s.default, t.default)) return true;
  }
  if ((s.generated === null) !== (t.generated === null)) return true;
  if (
    s.generated &&
    t.generated &&
    (s.generated.stored !== t.generated.stored ||
      !sameText(ctx, s.generated.expression, t.generated.expression))
  )
    return true;
  if ((s.collation ?? null) !== (t.collation ?? null)) return true;
  return !ctx.options.ignoreComments && (s.comment ?? null) !== (t.comment ?? null);
}

export function columnItems(ctx: CompareContext, S: TableStructure, T: TableStructure): DraftItem[] {
  const table = S.ref.name;
  const { added, removed, both } = pair(
    S.columns,
    T.columns,
    (c) => c.name,
    (c) => c.name,
    renamesFor(ctx, 'column', table),
  );
  const text = (c: ColumnDef, side: 'source' | 'target') =>
    columnText(ctx.dialect, columnDefinition(ctx, c, side));
  const items: DraftItem[] = [];
  for (const s of added) {
    const at = S.columns.indexOf(s);
    const after = ctx.rules.family === 'mysql' ? { after: S.columns[at - 1]?.name ?? null } : {};
    items.push(
      child(
        'column',
        'added',
        s.name,
        [text(s, 'source'), null],
        [part('alter', { kind: 'addColumn', column: columnDefinition(ctx, s, 'source'), ...after })],
        {
          failure: s.generated === null ? null : generatedFailure(table, s.name),
        },
      ),
    );
  }
  for (const t of removed)
    items.push(
      child(
        'column',
        'removed',
        t.name,
        [null, text(t, 'target')],
        [part('alter', { kind: 'dropColumn', name: t.name })],
        { destructive: true },
      ),
    );
  for (const [s, t] of both) {
    if (s.name === t.name && !columnsDiffer(ctx, s, S, t, T)) continue;
    const column = columnDefinition(ctx, s, 'source');
    if (ctx.options.ignoreComments) column.comment = t.comment;
    const generated = s.generated !== null || t.generated !== null;
    items.push(
      child(
        'column',
        'changed',
        s.name,
        [text(s, 'source'), text(t, 'target')],
        [part('alter', { kind: 'alterColumn', name: t.name, column })],
        {
          destructive: narrows(t, s, ctx.rules.typeOf(t, T), ctx.rules.typeOf(s, S), ctx.rules.family),
          failure: generated ? generatedFailure(table, s.name) : null,
        },
      ),
    );
  }
  return items.sort(byName);
}
