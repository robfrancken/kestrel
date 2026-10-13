import type { WorkspaceState } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';

// workspace.*, drafts.* and uiState.* with the per-applet WorkspaceState (spec 02 §2.10, §5.18). Owner: WP 1.7.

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
  activeProject: null,
};

contract('workspace', ({ test }) => {
  test('saves and loads a window, keeping parts for applets this version does not know', async ({ core }) => {
    await core.workspace.save({ state });
    expect(await core.workspace.load({ windowId: 'w1' })).toEqual(state);
    expect(await core.workspace.listWindows()).toContain('w1');
  });

  test('lists and deletes windows', async ({ core }) => {
    await core.workspace.save({ state: { ...state, windowId: 'w-contract' } });
    expect(await core.workspace.listWindows()).toContain('w-contract');
    await core.workspace.deleteWindow({ windowId: 'w-contract' });
    expect(await core.workspace.listWindows()).not.toContain('w-contract');
    expect(await core.workspace.load({ windowId: 'w-contract' })).toBeNull();
  });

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

contract('drafts', ({ test }) => {
  test('saves, gets and deletes a draft', async ({ core }) => {
    const draft = {
      tabId: 't1',
      content: 'SELECT 1',
      cursor: 8,
      selection: null,
      updatedAt: '2026-10-02T10:00:00.000Z',
    };
    expect(await core.drafts.get({ tabId: 't1' })).toBeNull();
    await core.drafts.save({ draft });
    expect(await core.drafts.get({ tabId: 't1' })).toEqual(draft);
    await core.drafts.delete({ tabId: 't1' });
    expect(await core.drafts.get({ tabId: 't1' })).toBeNull();
  });
});

contract('uiState', ({ test }) => {
  test('keeps any JSON value per key, null when unset', async ({ core }) => {
    expect(await core.uiState.get({ key: 'contract.k' })).toEqual({ value: null });
    await core.uiState.set({ key: 'contract.k', value: { widths: [100, 200] } });
    expect(await core.uiState.get({ key: 'contract.k' })).toEqual({ value: { widths: [100, 200] } });
  });
});
