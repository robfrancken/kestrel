import type { HistoryEntry, ObjectRef, SavedQuery } from '@suite/contracts';
import { quoteIdentifier } from '@suite/sql-tools';

import { dialectOf } from '#app/shared/dialect';
import type { FeatureContext, MenuContext } from '#app/shell/types';
import { named, type QueryTab } from './tab-controller';

// The entry points other features call (WP 2.3 items 7, 8 and 11; spec 03 §7.1): saving a tab, opening a saved query
// or a history entry, and the objectContext "New query" SQL.

const QUERYABLE = new Set(['table', 'view', 'materializedView', 'partition', 'foreignTable']);

/** Whether an object can be selected from. */
export const isQueryable = (ref: ObjectRef | undefined): ref is ObjectRef =>
  ref !== undefined && QUERYABLE.has(ref.kind);

/** `SELECT * FROM <qualified> LIMIT 100`, quoted for the connection's dialect. */
export function selectSql(ref: ObjectRef, engine: string | null): string {
  const dialect = dialectOf(engine);
  const qualifier = ref.schema ?? (dialect === 'mysql' || dialect === 'mariadb' ? ref.database : null);
  const parts = [qualifier, ref.name].filter((p): p is string => p !== null && p !== '');
  return `SELECT * FROM ${parts.map((p) => quoteIdentifier(p, dialect)).join('.')} LIMIT 100`;
}

export function objectQueryArgs(
  ctx: MenuContext,
  run: boolean,
): { sql: string; connectionId: string; run?: true } | undefined {
  const ref = ctx.target?.ref;
  if (!isQueryable(ref)) return undefined;
  const connectionId = ref.connectionId || (ctx.target?.connectionId ?? ctx['connection.id'] ?? '');
  return {
    sql: selectSql(ref, ctx['connection.engine']),
    connectionId,
    ...(run ? { run: true as const } : {}),
  };
}

export async function findSavedQuery(ctx: FeatureContext, id: string): Promise<SavedQuery | null> {
  const { queries } = await ctx.core.savedQueries.list();
  return queries.find((q) => q.id === id) ?? null;
}

/** history.search has no lookup by id: page back through it (500 at a time) until the entry turns up. */
export async function findHistoryEntry(ctx: FeatureContext, id: string): Promise<HistoryEntry | null> {
  let before: string | undefined;
  for (let page = 0; page < 40; page++) {
    const entries = await ctx.core.history.search({ limit: 500, ...(before ? { before } : {}) });
    const found = entries.find((e) => e.id === id);
    if (found) return found;
    const last = entries[entries.length - 1];
    if (!last || entries.length < 500) return null;
    before = last.executedAt;
  }
  return null;
}

/**
 * Saves the tab (WP 2.3 item 8). A tab opened from a saved query updates it; otherwise the saved-queries feature's
 * dialog takes over when it exists, else a name prompt saves it for the current connection. Either way the tab then
 * follows the new query, so the next save updates it.
 */
export async function saveTab(
  ctx: FeatureContext,
  tab: QueryTab,
  options: { asNew: boolean; name?: string },
): Promise<SavedQuery | null> {
  await tab.flushDraft();
  const payload = tab.payload();
  const sql = tab.text.value;
  const existing = payload.savedQueryId ? await findSavedQuery(ctx, payload.savedQueryId) : null;
  if (existing && !options.asNew) {
    const { id, name, folderId, connectionId, order } = existing;
    const saved = await ctx.core.savedQueries.save({
      query: { id, name, sql, folderId, connectionId, order },
    });
    ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('query.save.saved', { name: saved.name }) });
    return saved;
  }
  const follow = (saved: SavedQuery): void =>
    ctx.tabs.update(tab.id, {
      title: saved.name,
      payload: { ...named(tab.payload()), savedQueryId: saved.id },
    });
  if (options.name === undefined && ctx.commands.exists('savedQueries.saveDialog')) {
    const saved = (await ctx.commands.execute('savedQueries.saveDialog', {
      sql,
      connectionId: tab.connectionId,
    })) as SavedQuery | null;
    if (saved) follow(saved);
    return saved;
  }
  const title = ctx.tabs.find((t) => t.id === tab.id)?.title ?? '';
  const name =
    options.name ??
    (await ctx.dialogs.prompt({
      title: ctx.i18n.t(options.asNew ? 'query.save.asTitle' : 'query.save.title'),
      label: ctx.i18n.t('query.save.name'),
      confirmLabel: ctx.i18n.t('query.save.confirm'),
      initial: existing ? ctx.i18n.t('query.save.copyName', { name: existing.name }) : title,
    }));
  if (!name?.trim()) return null;
  const saved = await ctx.core.savedQueries.save({
    query: {
      name: name.trim(),
      sql,
      folderId: existing?.folderId ?? null,
      connectionId: existing ? existing.connectionId : tab.connectionId,
      order: 0,
    },
  });
  follow(saved);
  ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('query.save.saved', { name: saved.name }) });
  return saved;
}
