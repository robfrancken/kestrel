import type { CoreClient } from '@suite/rpc';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';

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
});
