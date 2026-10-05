import type { WorkspaceState } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';

// workspace.* with the per-applet WorkspaceState (spec 02 §2.10, §5.18). Owner: WP 1.7, which removes the mockOnly
// marks when the core's workspace handlers land.

const WP = '1.7';

const layout = {
  sidebarWidth: 260,
  rightPanel: { open: false, width: 320, view: null },
  bottomPanel: { open: true, height: 200, view: 'consoleLog' },
};

const state: WorkspaceState = {
  windowId: 'w1',
  activeApplet: 'database',
  database: { activeConnectionId: null, connections: [], layout },
  applets: { deploy: { layout, data: { written: 'by a newer version' } } },
};

contract('workspace', ({ test }) => {
  test(
    'saves and loads a window, keeping parts for applets this version does not know',
    async ({ core }) => {
      await core.workspace.save({ state });
      expect(await core.workspace.load({ windowId: 'w1' })).toEqual(state);
      expect(await core.workspace.listWindows()).toContain('w1');
    },
    { mockOnly: WP },
  );

  test('rejects the pre-suite shape as invalid params', async ({ core }) => {
    const old = { windowId: 'w1', activeConnectionId: null, connections: [], layout };
    await expect(core.workspace.save({ state: old as never })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('rejects a malformed applet id', async ({ core }) => {
    await expect(
      core.workspace.save({ state: { ...state, activeApplet: 'Data Base' } }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
