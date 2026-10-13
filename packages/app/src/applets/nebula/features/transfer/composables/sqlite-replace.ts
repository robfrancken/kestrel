import { toSuiteError } from '@suite/contracts';

import { useConnectionsStore } from '../../../../../shell/stores/connections';
import type { FeatureContext } from '../../../../../shell/types';
import { useTransferUiStore } from '../stores/ui';

// SQLite "replace with backup" (XFER-4, C2 gap 17). The core replaces the file only while no session uses it, so an
// open connection is closed first (the user confirmed that), and reopened in the background once the restore job
// finishes, fails, or never starts. If reopening fails, an error dialog offers Reconnect (WP 3.6, CONS-17).

/** Whether the window has the connection open. */
export function isOpen(connectionId: string): boolean {
  return useConnectionsStore().states[connectionId]?.state === 'ready';
}

/** Reopens the connection and refreshes the explorer; a failure opens the error dialog with Reconnect. */
export async function reconnect(ctx: FeatureContext, connectionId: string): Promise<void> {
  try {
    useConnectionsStore().opened(await ctx.core.connections.open({ id: connectionId }));
  } catch (error) {
    useTransferUiStore().reopenFailure = {
      connectionId,
      failure: { title: ctx.i18n.t('transfer.restore.reopenFailed'), error: toSuiteError(error) },
    };
    return;
  }
  if (ctx.commands.exists('explorer.refresh'))
    await ctx.commands.execute('explorer.refresh', { connectionId }).catch(() => undefined);
}

/** Runs `start` (which submits transfer.restore and returns its job id, or null) with the connection closed. */
export async function withConnectionClosed(
  ctx: FeatureContext,
  connectionId: string,
  start: () => Promise<string | null>,
): Promise<string | null> {
  if (!isOpen(connectionId)) return start();
  const finished = new Set<string>();
  let jobId: string | null = null;
  let reopened = false;
  const reopen = async (): Promise<void> => {
    if (reopened) return;
    reopened = true;
    stop();
    await reconnect(ctx, connectionId);
  };
  // Subscribed before the job starts, so a quick job's job.finished isn't missed.
  const stop = ctx.core.on('job.finished', (event) => {
    finished.add(event.jobId);
    if (event.jobId === jobId) void reopen();
  });
  try {
    await ctx.core.connections.close({ id: connectionId });
  } catch (error) {
    // Still open: nothing to reopen, only the listener to drop.
    stop();
    throw error;
  }
  try {
    jobId = await start();
  } catch (error) {
    void reopen();
    throw error;
  }
  if (jobId === null || finished.has(jobId)) void reopen();
  return jobId;
}
