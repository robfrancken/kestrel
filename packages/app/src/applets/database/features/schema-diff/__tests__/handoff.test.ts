import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CONNECTION_IDS,
  mountDiff,
  payloadOf,
  run,
  settle,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';

// The hand-off database.compareSchemas (WP 5.12 Task 7.4, DIFF-5, suite principles §5): two Project environments,
// each resolved to its one linked connection, open the tab pre-filled. Nothing is compared on arrival.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('database.compareSchemas', () => {
  it('opens the tab with both environments’ connections, and compares nothing', async () => {
    app = await mountDiff(CONNECTION_IDS.localSqlite, { scenario: 'projects' });
    const compares = watchRequests(app, 'diff.compare');
    await run(app, 'database.compareSchemas', {
      projectId: PROJECT_IDS.shop,
      payload: { environments: ['local', 'local'] },
    });
    await waitFor('schemaDiff.tab');
    await settle(100);
    expect(payloadOf(app).source.connectionId).toBe(CONNECTION_IDS.localSqlite);
    expect(payloadOf(app).target.connectionId).toBe(CONNECTION_IDS.localSqlite);
    expect(compares).toEqual([]);
  });

  it('opens the Project overview when an environment has no single linked connection', async () => {
    const overviews: unknown[] = [];
    app = await mountDiff(CONNECTION_IDS.localSqlite, {
      scenario: 'projects',
      stubs: [{ id: 'projects.showOverview', title: 'stub', run: (args) => void overviews.push(args) }],
    });
    await run(app, 'database.compareSchemas', {
      projectId: PROJECT_IDS.oldShop,
      payload: { environments: ['local', 'local'] },
    });
    await settle(100);
    expect(overviews).toEqual([{ projectId: PROJECT_IDS.oldShop, environmentKey: 'local' }]);
    expect(app.shell.tabs.active()?.type).not.toBe('schemaDiff');
  });

  it('refuses arguments that aren’t two environment keys', async () => {
    app = await mountDiff(CONNECTION_IDS.localSqlite, { scenario: 'projects' });
    await expect(
      run(app, 'database.compareSchemas', {
        projectId: PROJECT_IDS.shop,
        payload: { environments: ['local'] },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
