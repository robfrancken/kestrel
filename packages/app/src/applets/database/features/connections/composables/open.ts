import type { PlatformService, FeatureContext } from '../../../../../shell/types';
import { useConnectionsStore } from '../../../../../shell/stores/connections';
import { useWorkspaceStore } from '../../../../../shell/stores/workspace';

// Opening a saved connection (WP 1.11 scope item 4): in this window, or in a new one.

/** The shell's platform also opens windows (spec 02 §10 `window.newWindow`); FeatureContext's type leaves it out. */
function canOpenWindows(
  platform: PlatformService,
): platform is PlatformService & { newWindow(opts?: { connectionId?: string }): void } {
  return typeof (platform as { newWindow?: unknown }).newWindow === 'function';
}

export async function openConnection(
  ctx: FeatureContext,
  connectionId: string,
  options: { newWindow?: boolean } = {},
): Promise<void> {
  if (options.newWindow) {
    if (canOpenWindows(ctx.platform)) ctx.platform.newWindow({ connectionId });
    return;
  }
  const connections = useConnectionsStore();
  const info = await ctx.core.connections.open({ id: connectionId });
  connections.opened(info);
  useWorkspaceStore().setActiveConnection(connectionId);
  await connections.refresh(ctx.core);
}
