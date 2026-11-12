import { toSuiteError, type CellValue, type ObjectRef } from '@suite/contracts';
import type { GridMenuItem } from '@suite/grid';
import { toRaw } from 'vue';

import { dialectOf } from '#app/shared/dialect';
import type { EditStore, EditTarget } from '#app/shared/edits';
import { errorText } from '#app/shared/error-text';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { plainColumn } from './php';
import { knownBlock, tableBlock } from './place';
import { fixPlan, whereFor } from './staged';

// The senders of workflows #3 and #4 (suite principles §5.3), shared by the table browser and editable query results:
// "Open this row as a model" in a row's menu, and "Fix this through the app" beside Review. Each is off, with the
// reason in its label or tooltip, until the window's Project is a Laravel app whose environment links the table's
// connection, and the table is one its models read: in the connection's current database and schema, with a name a
// model class comes from. A hand-over that fails says so in a toast. They hand over to the database applet's own commands, which build the scratchpad; features never import
// each other.

export const INSPECT_ROW_COMMAND = 'database.inspectRowAsModel';
export const FIX_THROUGH_APP_COMMAND = 'database.fixThroughApp';
export const SCRATCHPAD_COMMAND = 'code.newScratchpad';

/** Whether the window can hand over at all: the command is registered, and so is the code applet's scratchpad. */
const offered = (ctx: FeatureContext, command: string): boolean =>
  ctx.commands.exists(command) && ctx.commands.exists(SCRATCHPAD_COMMAND);

/** The catalogue's table: exactly an ObjectRef's fields, as plain data (its payload schema is strict). */
function tableOf(ref: ObjectRef): ObjectRef {
  const { connectionId, database, schema, name, kind, signature } = toRaw(ref);
  return { connectionId, database, schema, name, kind, ...(signature === undefined ? {} : { signature }) };
}

/** Why this table's rows can't go through the window's Project environment's app, or null when they can. */
function placeReason(ctx: FeatureContext, table: ObjectRef): string | null {
  const block =
    tableBlock(table, useConnectionsStore().infos[table.connectionId]) ??
    knownBlock(ctx.core, useWorkspaceStore().activeProject, table.connectionId);
  return block === null ? null : `database.throughApp.reason.${block}`;
}

/** The error toast for a hand-over the shell refused (a code or WHERE over the catalogue's cap), on either side. */
export function failed(ctx: Pick<FeatureContext, 'toasts' | 'i18n'>, cause: unknown): void {
  ctx.toasts.show({
    kind: 'error',
    title: ctx.i18n.t('database.throughApp.error.failed'),
    description: errorText(toSuiteError(cause), ctx.i18n),
  });
}

/** Starts the check for a table's connection, so its row menu is ready when it first opens. */
export function primeThroughApp(ctx: FeatureContext, connectionId: string): void {
  if (offered(ctx, INSPECT_ROW_COMMAND))
    knownBlock(ctx.core, useWorkspaceStore().activeProject, connectionId);
}

/** The row menu's "Open this row as a model"; null (left out) when the window can't hand over at all. */
export function inspectRowItem(
  ctx: FeatureContext,
  table: ObjectRef,
  key: Record<string, CellValue> | null,
): GridMenuItem | null {
  if (!offered(ctx, INSPECT_ROW_COMMAND)) return null;
  const reason =
    key === null
      ? 'database.throughApp.reason.noKey'
      : Object.keys(key).every(plainColumn)
        ? placeReason(ctx, table)
        : 'database.throughApp.reason.columnName';
  const label = ctx.i18n.t('database.throughApp.inspect');
  return {
    type: 'item',
    id: 'row.inspectAsModel',
    // UI clarity: a disabled menu item can't show a tooltip, so its label carries the reason.
    label:
      reason === null
        ? label
        : ctx.i18n.t('database.throughApp.because', { label, reason: ctx.i18n.t(reason) }),
    disabled: reason !== null,
    run: () => {
      const place = useWorkspaceStore().activeProject;
      if (key === null || place === null) return;
      void ctx.commands
        .execute(INSPECT_ROW_COMMAND, { ...place, payload: { table: tableOf(table), key } })
        .catch((cause: unknown) => failed(ctx, cause));
    },
  };
}

export interface FixAction {
  /** Why the button is off (translated), or null when it's on. Reactive: it follows the staged edits. */
  reason: string | null;
  run(): Promise<void>;
}

/**
 * "Fix this through the app" for a table's staged edits: one change to changed rows, handed over with a WHERE that names
 * exactly those rows, its values filled in by the core's inliner for the connection's dialect. Null (no button) when
 * the window can't hand over at all. The staged edits stay staged: the user discards them, or reviews them, after.
 */
export function fixAction(ctx: FeatureContext, store: EditStore, target: () => EditTarget): FixAction | null {
  if (!offered(ctx, FIX_THROUGH_APP_COMMAND)) return null;
  // The staged state is a new object on every change: reading it makes a caller's computed follow the edits.
  void store.state.value;
  const { ref, keyColumns } = target();
  const plan = fixPlan(store, keyColumns);
  const reason = 'block' in plan ? `database.throughApp.reason.${plan.block}` : placeReason(ctx, ref);
  return {
    reason: reason === null ? null : ctx.i18n.t(reason),
    async run() {
      const place = useWorkspaceStore().activeProject;
      if (reason !== null || 'block' in plan || place === null) return;
      const engine = useConnectionsStore().infos[ref.connectionId]?.engine;
      const where = whereFor(plan.keys, dialectOf(engine));
      const filled =
        where === null
          ? null
          : where.bindings.length === 0
            ? where.sql
            : await ctx.core.code.queries
                .inline({ connectionId: ref.connectionId, sql: where.sql, bindings: where.bindings })
                .then((result) => (result.inlined ? result.sql : null))
                .catch(() => null);
      if (filled === null) {
        ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('database.throughApp.error.where') });
        return;
      }
      await ctx.commands
        .execute(FIX_THROUGH_APP_COMMAND, {
          ...place,
          payload: { table: tableOf(ref), where: filled, changes: plan.changes },
        })
        .catch((cause: unknown) => failed(ctx, cause));
    },
  };
}
