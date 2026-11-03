import { toSuiteError } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';

// Closing the window's connection (C2 gap 8, CONN-8): its tabs close first, each tab type asking about what it
// would lose (pending edits, an open transaction); if one stays open, so does the connection. Then the window shows
// its welcome view and lets go of the connection in the core.

/** Resolves true once the connection is closed in this window, false when a tab kept it open. */
export async function closeConnection(ctx: FeatureContext, connectionId: string): Promise<boolean> {
  const workspace = useWorkspaceStore();
  const tabs = workspace.connections.find((c) => c.connectionId === connectionId)?.tabs ?? [];
  for (const tab of [...tabs]) if (!(await ctx.tabs.close(tab.id))) return false;
  if (workspace.activeConnectionId === connectionId) workspace.setActiveConnection(null);
  useConnectionsStore().closed(connectionId);
  try {
    await ctx.core.connections.close({ id: connectionId });
  } catch (error) {
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t('connections.closeFailed'),
      description: errorText(toSuiteError(error), ctx.i18n),
    });
  }
  return true;
}
