import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { disposeActivityTabs } from '../stores/activity';
import { ACTIVITY_TAB_TYPE } from '../feature';
import { CONNECTION_IDS, mountActivity, settle, type ActivityApp } from './helpers';

// The hand-off database.openServerActivity (server observability, contract 2.64.0): the monitor applet's way to the
// Server activity of a database it found. The connection the link names, else the environment's one linked connection,
// else the Project overview. It opens the tab and nothing else.

let app: ActivityApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  disposeActivityTabs();
  vi.restoreAllMocks();
});

const activityTabs = (a: ActivityApp) =>
  a.shell.workspace.current().tabs.filter((tab) => tab.type === ACTIVITY_TAB_TYPE);
const mount = () =>
  mountActivity(CONNECTION_IDS.localSqlite, { scenario: 'projects', standIns: ['projects.showOverview'] });

describe('database.openServerActivity, a hand-off', () => {
  it('opens Server activity on the connection the link names, or the environment’s one linked connection', async () => {
    app = await mount();
    await app.shell.commands.execute('database.openServerActivity', {
      targetId: CONNECTION_IDS.localSqlite,
      payload: {},
    });
    await settle();
    expect(activityTabs(app).map((tab) => tab.connectionId)).toEqual([CONNECTION_IDS.localSqlite]);
    await app.shell.commands.execute('database.openServerActivity', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      payload: {},
    });
    await settle();
    // The same connection's tab, focused again.
    expect(activityTabs(app)).toHaveLength(1);
    expect(app.calls.get('projects.showOverview')).toBeUndefined();
  });

  it('opens the Project overview where the environment has no single linked connection', async () => {
    app = await mount();
    await app.shell.commands.execute('database.openServerActivity', {
      projectId: PROJECT_IDS.oldShop,
      environmentKey: 'local',
      payload: {},
    });
    await settle();
    expect(app.calls.get('projects.showOverview')).toEqual([
      { projectId: PROJECT_IDS.oldShop, environmentKey: 'local' },
    ]);
    expect(activityTabs(app)).toEqual([]);
  });

  it('refuses a payload the strict envelope doesn’t allow, and opens nothing', async () => {
    app = await mount();
    await expect(
      app.shell.commands.execute('database.openServerActivity', {
        targetId: CONNECTION_IDS.localSqlite,
        payload: { sql: 'KILL 1' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(activityTabs(app)).toEqual([]);
  });
});
