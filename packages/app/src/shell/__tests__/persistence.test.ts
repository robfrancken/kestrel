import type { CoreClient } from '@suite/rpc';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { autosaveWorkspace } from '../persistence';
import { useWorkspaceStore } from '../stores/workspace';

// The last change before a reload or a close still reaches the core (spec 02 §5.18).

let saves: number;
let core: CoreClient;
let workspace: ReturnType<typeof useWorkspaceStore>;

beforeEach(() => {
  setActivePinia(createPinia());
  workspace = useWorkspaceStore();
  saves = 0;
  core = {
    workspace: {
      save: () => {
        saves++;
        return Promise.resolve();
      },
    },
  } as unknown as CoreClient;
});

const change = async (): Promise<void> => {
  workspace.setActiveConnection(`c${Math.random()}`);
  await Promise.resolve();
};

describe('autosaveWorkspace', () => {
  it('saves a pending change at once when the page is hidden', async () => {
    const dispose = autosaveWorkspace(core, workspace, 60_000);
    await change();
    expect(saves).toBe(0);
    window.dispatchEvent(new Event('pagehide'));
    expect(saves).toBe(1);
    window.dispatchEvent(new Event('pagehide'));
    expect(saves).toBe(1);
    dispose();
  });

  it('saves a pending change when disposed, and nothing when none is pending', async () => {
    const dispose = autosaveWorkspace(core, workspace, 60_000);
    await change();
    dispose();
    expect(saves).toBe(1);
    const again = autosaveWorkspace(core, workspace, 60_000);
    again();
    expect(saves).toBe(1);
  });

  describe('when the core is restarting', () => {
    afterEach(() => vi.useRealTimers());

    it('retries a failed save until it lands, without waiting for another change', async () => {
      vi.useFakeTimers();
      let failures = 2;
      core = {
        workspace: {
          save: () => {
            saves++;
            return failures-- > 0 ? Promise.reject(new Error('core down')) : Promise.resolve();
          },
        },
      } as unknown as CoreClient;
      const dispose = autosaveWorkspace(core, workspace, 500);
      await change();
      await vi.advanceTimersByTimeAsync(500);
      expect(saves).toBe(1);
      await vi.advanceTimersByTimeAsync(500);
      expect(saves).toBe(2);
      await vi.advanceTimersByTimeAsync(500);
      expect(saves).toBe(3);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(saves).toBe(3);
      dispose();
    });

    it('stops retrying once disposed', async () => {
      vi.useFakeTimers();
      core = {
        workspace: {
          save: () => {
            saves++;
            return Promise.reject(new Error('core down'));
          },
        },
      } as unknown as CoreClient;
      const dispose = autosaveWorkspace(core, workspace, 500);
      await change();
      await vi.advanceTimersByTimeAsync(500);
      dispose();
      const atDispose = saves;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(saves).toBe(atDispose);
    });
  });
});
