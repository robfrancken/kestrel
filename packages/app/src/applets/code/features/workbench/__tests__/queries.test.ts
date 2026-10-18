import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONNECTION_IDS } from '#app/shell/__tests__/harness';
import { useRunsStore } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import { byTestId, click, mountCode, openScratchpad, settle, until, waitFor, type TestApp } from './helpers';

// Run-code C4 task 5: the Queries tab's "Open in {applet.database}", shown only when the run's environment links a
// database connection and the database applet's query.newTab is there.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

async function runAndShowQueries(name: string): Promise<void> {
  await openScratchpad(app as TestApp, name);
  // The mock runs the showcase (three queries) for this code.
  const tab = useWorkbenchTabsStore().active;
  if (tab) useScratchpadsStore().editCode(tab.ref, 'User::latest()->first();');
  await click('code.toolbar.run');
  const tabId = useWorkbenchTabsStore().activeId ?? '';
  await until(() => useRunsStore().current(tabId)?.finished != null);
  await click('code.output.tab.queries');
  await waitFor('code.queries.0.sql');
  await settle(20);
}

describe('Open in the database applet', () => {
  it("opens the query in a new tab on the environment's linked connection", async () => {
    app = await mountCode();
    const execute = vi.spyOn(app.shell.commands, 'execute');
    await runAndShowQueries('users');
    await click('code.queries.0.open');
    expect(execute).toHaveBeenCalledWith('query.newTab', {
      sql: 'select * from `users` order by `created_at` desc limit 1',
      connectionId: CONNECTION_IDS.localSqlite,
    });
    await until(() => app?.shell.workspace.activeApplet === 'database');
  });

  it('is hidden when the run had no environment', async () => {
    app = await mountCode();
    await runAndShowQueries('scratch');
    expect(byTestId('code.queries.0.open')).toBeNull();
  });

  it('is hidden without the database applet’s query tabs', async () => {
    app = await mountCode({ without: ['query'] });
    await runAndShowQueries('users');
    expect(byTestId('code.queries.0.open')).toBeNull();
  });
});
