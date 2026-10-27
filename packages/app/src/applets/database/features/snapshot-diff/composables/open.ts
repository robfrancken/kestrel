import { plain, useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext, HandoffArgs } from '#app/shell/types';
import { SNAPSHOT_DIFF_TAB, type SnapshotDiffPayload } from '../types';

// The hand-off database.openSnapshotDiff (capture and snapshot design §16.4, WP 13.19b): review's finding and sites'
// snapshot list hand over a step diff's id. The shell has already checked the envelope against the catalogue's (the
// id alone, in the snapshot id pattern), and the command isn't a link. The view only reads the diff, so it opens in
// the connection the caller names (`targetId`, opened through the connections feature, its prompts included) or in
// the one on screen; with none at all, a toast says to open one.

export async function openSnapshotDiff(
  ctx: FeatureContext,
  args: HandoffArgs<SnapshotDiffPayload>,
): Promise<string | null> {
  const workspace = useWorkspaceStore();
  const { targetId } = args;
  if (
    targetId !== undefined &&
    workspace.activeConnectionId !== targetId &&
    ctx.commands.exists('connections.open')
  )
    if ((await ctx.commands.execute('connections.open', { connectionId: targetId })) === false) return null;
  if (workspace.activeConnectionId === null) {
    ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('snapshotDiff.noConnectionOpen') });
    return null;
  }
  const payload: SnapshotDiffPayload = { diffId: args.payload.diffId };
  return ctx.tabs.open(
    {
      type: SNAPSHOT_DIFF_TAB,
      title: ctx.i18n.t('snapshotDiff.tab.title'),
      connectionId: workspace.activeConnectionId,
      pinned: false,
      payload: plain(payload),
    },
    { activate: true },
  );
}
