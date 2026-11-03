import { useConnectionsStore } from '#app/shell/stores/connections';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext, TabOf } from '#app/shell/types';
import type { QueryTabPayload } from '../composables/tab-controller';
import { fileHome } from './home';
import { fileOf } from './open-save';
import { fileName, folderName, samePath, tildePath, type Platform } from './paths';

// What the query tab type shows and keeps for a file tab (database 1.x §6.1, E11): its title, the modified dot and
// tooltip, hot exit, and the toast when only modified file tabs came back.

/** The file name, and its folder when another tab has a file of the same name ("orders.sql — reports"). */
export function fileTabTitle(
  tab: TabOf<QueryTabPayload>,
  platform: Platform,
  i18n: FeatureContext['i18n'],
): string {
  const file = tab.payload.file;
  if (!file) return tab.title;
  const name = fileName(file.path);
  const clash = useWorkspaceStore().tabs.some((other) => {
    const path = fileOf(other)?.path;
    return (
      other.id !== tab.id &&
      path !== undefined &&
      samePath(fileName(path), name, platform) &&
      !samePath(path, file.path, platform)
    );
  });
  return clash ? i18n.t('query.file.tabTitle', { name, folder: folderName(file.path) }) : name;
}

/** Reactive (the payload is store state): the dot, and the path with ~ as the tooltip. */
export function fileTabStatus(
  tab: TabOf<QueryTabPayload>,
): { modified: boolean; description: string } | null {
  const file = tab.payload.file;
  return file ? { modified: file.modified, description: tildePath(file.path, fileHome()) } : null;
}

/** Hot exit: a file tab with unsaved changes comes back even with startup.restoreTabs off. */
export const restoresAlways = (tab: TabOf<QueryTabPayload>): boolean => tab.payload.file?.modified === true;

/**
 * With startup.restoreTabs off, only modified file tabs came back and the window opens without a connection: a toast
 * per connection offers to open it, which shows them.
 */
export function offerKeptFiles(ctx: FeatureContext, open: (connectionId: string) => Promise<unknown>): void {
  const workspace = useWorkspaceStore();
  if (useSettingsStore().get('startup.restoreTabs') || workspace.activeConnectionId !== null) return;
  const connections = useConnectionsStore();
  for (const bucket of workspace.connections) {
    if (!bucket.tabs.some((tab) => fileOf(tab)?.modified === true)) continue;
    const connectionId = bucket.connectionId;
    const name = connections.byId(connectionId)?.name ?? '';
    ctx.toasts.show({
      kind: 'info',
      title: ctx.i18n.t('query.file.toast.kept', { connection: name }),
      action: {
        label: name
          ? ctx.i18n.t('query.file.toast.openConnection', { connection: name })
          : ctx.i18n.t('query.file.toast.open'),
        run: () => void open(connectionId).catch(() => undefined),
      },
    });
  }
}
