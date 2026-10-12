import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';

import { useConnectionsStore } from '../../../../../shell/stores/connections';
import type { FeatureContext } from '../../../../../shell/types';
import { withConnectionClosed } from '../composables/sqlite-replace';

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
});
