import type { ConnectionTabs, WorkspaceState } from '@suite/contracts';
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

  // WP 4.1 for WP 5.14: editor groups in a connection's tabs.
  const tabs = ['a', 'b'].map((id) => ({
    id,
    type: 'query',
    title: id,
    connectionId: 'c1',
    pinned: false,
    payload: null,
  }));
  const withTabs = (groups?: ConnectionTabs['groups']): WorkspaceState => ({
    ...state,
    database: {
      ...state.database,
      connections: [
        {
          connectionId: 'c1',
          tabs,
          activeTabId: 'a',
          database: null,
          schema: null,
          ...(groups ? { groups } : {}),
        },
      ],
    },
  });
  const split = (left: string[], right: string[]): NonNullable<ConnectionTabs['groups']> => ({
    root: {
      kind: 'split',
      direction: 'row',
      sizes: [0.5, 0.5],
      children: [
        { kind: 'group', id: 'g1', tabIds: left, activeTabId: left[0] ?? null },
        { kind: 'group', id: 'g2', tabIds: right, activeTabId: right[0] ?? null },
      ],
    },
    activeGroupId: 'g1',
  });

  test('a v1 workspace loads with no groups', async ({ core }) => {
    await core.workspace.save({ state: withTabs() });
    const loaded = await core.workspace.load({ windowId: 'w1' });
    expect(loaded?.database.connections[0]).not.toHaveProperty('groups');
  });

  test('groups round-trip', async ({ core }) => {
    const state = withTabs(split(['a'], ['b']));
    await core.workspace.save({ state });
    expect((await core.workspace.load({ windowId: 'w1' }))?.database.connections[0]?.groups).toEqual(
      split(['a'], ['b']),
    );
  });

  test('refuses a tab in two groups', async ({ core }) => {
    await expect(core.workspace.save({ state: withTabs(split(['a', 'b'], ['b'])) })).rejects.toMatchObject({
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
