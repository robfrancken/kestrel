import type { CellValue, CodeRunLevel, ObjectRef } from '@suite/contracts';

import {
  failed,
  fixThroughAppCode,
  inspectRowCode,
  placeBlock,
  plainColumn,
  SCRATCHPAD_COMMAND,
  tableBlock,
} from '#app/shared/through-app';
import { useConnectionsStore } from '#app/shell/stores/connections';
import type { FeatureContext, HandoffArgs } from '#app/shell/types';

// Workflows #3 and #4 (suite principles §5.3): a row, or a staged change, becomes a scratchpad in the code applet that
// does the same through the app's Eloquent model. It runs where the row came from: the envelope's Project environment,
// which must be a Laravel app linking the row's connection, the table must be in the connection's current database and
// schema with a name a model class comes from, and every column name one Laravel reads as a name (all checked again
// here, not only by the senders). The code applet then holds it to that environment's safety level; nothing runs on
// arrival. A scratchpad that can't open says so in a toast.

export type InspectRowArgs = HandoffArgs<{ table: ObjectRef; key: Record<string, CellValue> }>;
export type FixThroughAppArgs = HandoffArgs<{
  table: ObjectRef;
  where: string;
  changes: Record<string, CellValue>;
}>;

/** The scratchpad catalogue's name cap. */
const NAME_MAX = 200;

async function handOver(
  ctx: FeatureContext,
  args: HandoffArgs<{ table: ObjectRef }>,
  columns: string[],
  build: (comments: string[]) => string | null,
  scratchpad: { level: CodeRunLevel; name: string; comments: string[] },
): Promise<void> {
  const { projectId, environmentKey, payload } = args;
  const { table } = payload;
  const place =
    projectId !== undefined && environmentKey !== undefined ? { projectId, environmentKey } : null;
  const block =
    tableBlock(table, useConnectionsStore().infos[table.connectionId]) ??
    (columns.every(plainColumn) ? null : 'columnName') ??
    (await placeBlock(ctx.core, place, table.connectionId));
  if (block !== null || place === null) {
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t('throughApp.error.place'),
      description: ctx.i18n.t(`database.throughApp.reason.${block ?? 'noProject'}`),
    });
    return;
  }
  const code = build(scratchpad.comments.map((key) => ctx.i18n.t(key)));
  if (code === null) {
    ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('throughApp.error.code') });
    return;
  }
  await ctx.commands
    .execute(SCRATCHPAD_COMMAND, {
      ...place,
      payload: { code, level: scratchpad.level, name: scratchpad.name.slice(0, NAME_MAX) },
    })
    .catch((cause: unknown) => failed(ctx, cause));
}

/** database.inspectRowAsModel: a Read-only scratchpad that loads the row through its model. */
export function inspectRowAsModel(ctx: FeatureContext, args: InspectRowArgs): Promise<void> {
  const { table, key } = args.payload;
  return handOver(ctx, args, Object.keys(key), (comments) => inspectRowCode(table.name, key, comments), {
    level: 'readOnly',
    name: ctx.i18n.t('throughApp.name.inspect', { table: table.name }),
    comments: ['throughApp.comment.inspect', 'throughApp.comment.model'],
  });
}

/** database.fixThroughApp: a Dry run scratchpad that applies the staged change through the model. */
export function fixThroughApp(ctx: FeatureContext, args: FixThroughAppArgs): Promise<void> {
  const { table, where, changes } = args.payload;
  return handOver(
    ctx,
    args,
    Object.keys(changes),
    (comments) => fixThroughAppCode(table.name, where, changes, comments),
    {
      level: 'dryRun',
      name: ctx.i18n.t('throughApp.name.fix', { table: table.name }),
      comments: ['throughApp.comment.fix', 'throughApp.comment.model', 'throughApp.comment.dryRun'],
    },
  );
}
