import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, CONNECTION_IDS, mountConnections, settle, waitFor, type TestApp } from './helpers';

// Suite integration §5.2, I4 task 7: the welcome view's This project section, from core data only.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

describe('This project', () => {
  it('is absent with the flag off, even with an active Project', async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': false } });
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'production' });
    await settle(50);
    expect(byTestId('connections.project')).toBeNull();
  });

  it('lists the connections linked to the active environment first; clicking one opens it', async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': true } });
    expect(byTestId('connections.project')).toBeNull();
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'staging' });
    const section = await waitFor('connections.project');
    expect(section.textContent).toContain('Staging');
    await waitFor(`connections.project.${CONNECTION_IDS.stagingShop}`);
    expect(byTestId(`connections.project.${CONNECTION_IDS.prodEu}`)).toBeNull();
    // Switching environment follows.
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    await waitFor(`connections.project.${CONNECTION_IDS.localSqlite}`);
    byTestId(`connections.project.${CONNECTION_IDS.localSqlite}`)?.click();
    await until(() => app?.shell.workspace.activeConnectionId === CONNECTION_IDS.localSqlite);
  });

  it('follows links changed in another window', async () => {
    app = await mountConnections({ scenario: 'projects', settings: { 'labs.projects': true } });
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    await waitFor(`connections.project.${CONNECTION_IDS.localSqlite}`);
    await app.mock.createClient({ windowId: 'w-other' }).projects.link({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: CONNECTION_IDS.devMaria,
    });
    await waitFor(`connections.project.${CONNECTION_IDS.devMaria}`);
  });

  it('"Link a connection…" opens the Project overview', async () => {
    const runs: unknown[] = [];
    app = await mountConnections({
      scenario: 'projects',
      settings: { 'labs.projects': true },
      extra: [
        {
          id: 'overview-stub',
          commands: [{ id: 'projects.showOverview', title: 'x', run: () => void runs.push('overview') }],
        },
      ],
    });
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    (await waitFor('connections.project.link')).click();
    await settle();
    expect(runs).toEqual(['overview']);
  });
});
