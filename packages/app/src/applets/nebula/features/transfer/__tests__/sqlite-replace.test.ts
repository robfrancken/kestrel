import { suiteError } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';

import { useConnectionsStore } from '../../../../../shell/stores/connections';
import type { FeatureContext } from '../../../../../shell/types';
import { reconnect, withConnectionClosed } from '../composables/sqlite-replace';
import { useTransferUiStore } from '../stores/ui';

// C2 gap 17: the close → restore → reopen wrapper's edge cases.

describe('withConnectionClosed', () => {
  it('stops listening for the job and starts nothing when the connection cannot be closed', async () => {
    setActivePinia(createPinia());
    useConnectionsStore().states = { c1: { state: 'ready', error: null } };
    const stop = vi.fn();
    const ctx = {
      core: {
        on: vi.fn(() => stop),
        connections: { close: () => Promise.reject(new Error('close failed')) },
      },
    } as unknown as FeatureContext;
    const start = vi.fn(() => Promise.resolve('job-1'));
    await expect(withConnectionClosed(ctx, 'c1', start)).rejects.toThrow('close failed');
    expect(stop).toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  // WP 3.6, CONS-17: only a toast said the reopen failed, and the connection stayed closed.
  it('offers Reconnect in an error dialog when reopening after the restore fails', async () => {
    setActivePinia(createPinia());
    useConnectionsStore().states = { c1: { state: 'ready', error: null } };
    let finish: (event: { jobId: string }) => void = () => undefined;
    const open = vi
      .fn()
      .mockRejectedValueOnce(suiteError('CONNECTION_REFUSED', 'database is locked'))
      .mockResolvedValueOnce({ id: 'c1' });
    const ctx = {
      core: {
        on: vi.fn((_event: string, handler: typeof finish) => {
          finish = handler;
          return () => undefined;
        }),
        connections: { close: () => Promise.resolve(), open },
      },
      commands: { exists: () => false },
      i18n: { t: (key: string) => key },
    } as unknown as FeatureContext;
    const opened = vi.spyOn(useConnectionsStore(), 'opened').mockImplementation(() => undefined);

    await withConnectionClosed(ctx, 'c1', () => Promise.resolve('job-1'));
    finish({ jobId: 'job-1' });
    await vi.waitFor(() => expect(useTransferUiStore().reopenFailure).not.toBeNull());
    const failure = useTransferUiStore().reopenFailure!;
    expect(failure.connectionId).toBe('c1');
    expect(failure.failure.title).toBe('transfer.restore.reopenFailed');
    expect(failure.failure.error.message).toBe('database is locked');

    useTransferUiStore().reopenFailure = null;
    await reconnect(ctx, 'c1');
    expect(open).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenCalledWith({ id: 'c1' });
    expect(useTransferUiStore().reopenFailure).toBeNull();
  });
});
