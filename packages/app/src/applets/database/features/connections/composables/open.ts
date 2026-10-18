import { toSuiteError } from '@suite/contracts';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext, PlatformService } from '#app/shell/types';
import { useConnectionsUiStore } from '../stores/ui';

// Opening a saved connection (WP 1.11 scope item 4): in this window, with progress from `connection.state` and
// errors with retry and edit, or in a new window.

/** The shell's platform also opens windows (spec 02 §10 `window.newWindow`); FeatureContext's type leaves it out. */
function canOpenWindows(
  platform: PlatformService,
): platform is PlatformService & { newWindow(opts?: { connectionId?: string }): void } {
  return typeof (platform as { newWindow?: unknown }).newWindow === 'function';
}

/** Resolves true once the connection is open (or a new window was asked for), false after showing the error. */
export async function openConnection(
  ctx: FeatureContext,
  connectionId: string,
  options: { newWindow?: boolean; background?: boolean } = {},
): Promise<boolean> {
  if (options.newWindow) {
    if (canOpenWindows(ctx.platform)) ctx.platform.newWindow({ connectionId });
    return true;
  }
  const ui = useConnectionsUiStore();
  const connections = useConnectionsStore();
  const name = connections.byId(connectionId)?.name ?? connectionId;
  const background = options.background === true;
  ui.opening = { connectionId, name, state: 'opening', detail: null, error: null, background };
  const off = ctx.core.on('connection.state', (event) => {
    if (event.connectionId !== connectionId || ui.opening?.connectionId !== connectionId) return;
    ui.opening = { ...ui.opening, state: event.state, detail: event.detail ?? null };
  });
  try {
    const info = await ctx.core.connections.open({ id: connectionId });
    connections.opened(info);
    const workspace = useWorkspaceStore();
    workspace.setActiveConnection(connectionId);
    // Opening a connection shows it, even the one already behind Home; a reopen the app does on its own doesn't.
    if (!background) workspace.home = false;
    if (ui.opening?.connectionId === connectionId) ui.opening = null;
    // lastUsedAt changed: the recents strip reads it.
    void connections.refresh(ctx.core).catch(() => undefined);
    return true;
  } catch (error) {
    // A background open's error waits like its progress did, so it doesn't take focus either.
    ui.opening = { connectionId, name, state: 'error', detail: null, error: toSuiteError(error), background };
    return false;
  } finally {
    off();
  }
}
