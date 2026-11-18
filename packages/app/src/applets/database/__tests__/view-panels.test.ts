import { afterEach, describe, expect, it } from 'vitest';

import { fixtureFeature } from '#app/shell/__tests__/fixtures/everything';
import {
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  type TestApp,
} from '#app/shell/__tests__/harness';
import consoleLog from '../features/console-log/feature';
import history from '../features/history/feature';
import savedQueries from '../features/saved-queries/feature';
import snippets from '../features/snippets/feature';

// Hunt 5, F8: View → Show query history, saved queries, snippets and Toggle console log did nothing before a connection
// was open, as their panels are in a connection's workspace. They are off until one is.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the View menu’s database panels', () => {
  it('are off until a connection is open', async () => {
    app = await mountTestApp({
      features: [
        fixtureFeature,
        ...[history, savedQueries, snippets, consoleLog].map((feature) => ({ feature, applet: 'database' })),
      ],
    });
    app.shell.workspace.home = false;
    await settle();
    const ids = ['history.show', 'savedQueries.show', 'snippets.show', 'consoleLog.toggle'];
    const enabled = (): (boolean | null)[] => ids.map((id) => app?.shell.commands.enabled(id) ?? null);
    expect(enabled()).toEqual([false, false, false, false]);
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await settle();
    expect(enabled()).toEqual([true, true, true, true]);
  });
});
