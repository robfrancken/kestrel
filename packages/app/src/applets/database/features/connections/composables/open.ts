import { toSuiteError } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext, PlatformService } from '#app/shell/types';
import { useConnectionsUiStore } from '../stores/ui';
import { usePromptsStore } from './prompts';

// Opening a saved connection (WP 1.11 scope item 4): in this window, with progress from `connection.state` and
// errors with retry and edit, or in a new window. Database 1.x §7.1: the progress can be cancelled (closing the
// connection in the core stops the open, a pre-connect command's process tree included), and a pre-connect command the
// user declined to run isn't an error. Neither is an unknown host key the user turned down: the open stops, the core
// neither connects nor keeps the key, and the window goes back to where it was.

/** The shell's platform also opens windows (spec 02 §10 `window.newWindow`); FeatureContext's type leaves it out. */
function canOpenWindows(
  platform: PlatformService,
): platform is PlatformService & { newWindow(opts?: { connectionId?: string }): void } {
  return typeof (platform as { newWindow?: unknown }).newWindow === 'function';
}

let lastAttempt = 0;
/** Attempts the user cancelled from the dialog, until their `connections.open` settles. */
const cancelled = new Set<number>();

/**
 * Resolves true once the connection is open (or a new window was asked for), false after showing the error. With
 * `database` (a hand-off's, local sites design §9.4), the connection's tab set is on that database before the explorer
 * follows it: the explorer switches its session there (sessions.configure), and shows its own error for one that
 * doesn't exist.
 */
export async function openConnection(
  ctx: FeatureContext,
  connectionId: string,
  options: { newWindow?: boolean; background?: boolean; database?: string } = {},
): Promise<boolean> {
  if (options.newWindow) {
    if (canOpenWindows(ctx.platform)) ctx.platform.newWindow({ connectionId });
    return true;
  }
  const ui = useConnectionsUiStore();
  const connections = useConnectionsStore();
  const name = connections.byId(connectionId)?.name ?? connectionId;
  const background = options.background === true;
  const attempt = ++lastAttempt;
  // A key turned down in an earlier open doesn't count for this one.
  usePromptsStore().takeRejectedHostKey(connectionId);
  /** The dialog still shows this attempt. */
  const showing = (): boolean => ui.opening?.attempt === attempt;
  ui.opening = { connectionId, attempt, name, state: 'opening', detail: null, error: null, background };
  const off = ctx.core.on('connection.state', (event) => {
    if (event.connectionId !== connectionId || !ui.opening || !showing()) return;
    ui.opening = { ...ui.opening, state: event.state, detail: event.detail ?? null };
  });
  try {
    const info = await ctx.core.connections.open({ id: connectionId });
    // Cancelled after the core had opened it: cancelOpening's close takes it down, so the window never uses it.
    if (cancelled.has(attempt)) return false;
    connections.opened(info);
    const workspace = useWorkspaceStore();
    workspace.setActiveConnection(connectionId);
    const tabSet = workspace.connections.find((set) => set.connectionId === connectionId);
    if (options.database !== undefined && tabSet) {
      tabSet.database = options.database;
      tabSet.schema = null;
    }
    // Opening a connection shows it, even the one already behind Home or a page; a reopen the app does on its own
    // doesn't.
    if (!background) workspace.reveal();
    if (showing()) ui.opening = null;
    // lastUsedAt changed: the recents strip reads it.
    void connections.refresh(ctx.core).catch(() => undefined);
    return true;
  } catch (error) {
    // Cancelled from the dialog (cancelOpening): it is closed already, and may show a newer attempt by now.
    if (cancelled.has(attempt)) return false;
    const failure = toSuiteError(error);
    if (failure.code === 'CANCELLED' && !showing()) return false;
    if (failure.code === 'SSH_HOST_KEY_UNKNOWN' && usePromptsStore().takeRejectedHostKey(connectionId)) {
      if (showing()) ui.opening = null;
      return false;
    }
    if (failure.code === 'PROMPT_CANCELLED' && failure.data?.['phase'] === 'preConnect') {
      if (showing()) ui.opening = null;
      ctx.toasts.show({ kind: 'info', title: ctx.i18n.t('connections.opening.notRun') });
      return false;
    }
    // A background open's error waits like its progress did, so it doesn't take focus either.
    ui.opening = { connectionId, attempt, name, state: 'error', detail: null, error: failure, background };
    return false;
  } finally {
    off();
    cancelled.delete(attempt);
  }
}

/**
 * The opening dialog's Cancel: closes the dialog, marks the attempt cancelled (whatever its open answers now, the
 * window ignores it) and lets go of the connection, which stops the open in the core or closes what it opened.
 */
export async function cancelOpening(ctx: FeatureContext): Promise<void> {
  const ui = useConnectionsUiStore();
  const opening = ui.opening;
  ui.opening = null;
  if (!opening) return;
  cancelled.add(opening.attempt);
  try {
    await ctx.core.connections.close({ id: opening.connectionId });
  } catch (error) {
    ctx.toasts.show({
      kind: 'error',
      title: ctx.i18n.t('connections.closeFailed'),
      reason: errorText(toSuiteError(error), ctx.i18n),
    });
  }
}
