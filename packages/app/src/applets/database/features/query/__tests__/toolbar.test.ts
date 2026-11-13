import { afterEach, describe, expect, it } from 'vitest';

import { primaryButtons } from '#app/shared/components/__tests__/buttons';
import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import { mountQuery, newTab, until, waitFor } from './helpers';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// D4 and UI-4b (board NebQuery): the query's page header has exactly one primary (`default`-variant) action, Run,
// with its shortcut as a keycap; Cancel shows beside it only while a run goes. The toolbar under it has none.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('query header and toolbar', () => {
  it('has Run as the only default-variant button, and keeps the toolbar to the session', async () => {
    app = await mountQuery();
    await newTab(app);
    const header = await waitFor('query.header');
    expect(primaryButtons(header).map((b) => b.getAttribute('data-testid'))).toEqual(['query.toolbar.run']);
    expect(byTestId('query.toolbar.run')?.textContent).toContain('Run');
    // UI-21 (board NebQuery): Save sits beside Run, outlined, not in the ··· menu.
    expect(byTestId('query.toolbar.save')?.getAttribute('data-variant')).toBe('outline');
    const toolbar = await waitFor('query.toolbar');
    expect(primaryButtons(toolbar)).toEqual([]);
    expect(toolbar.className).toContain('min-h-11');
  });

  it('says why Run is disabled while a run goes, and shows Cancel only then', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: '-- mock:delay=5000\nSELECT 1 AS a;' });
    await waitFor('query.header');
    const reason = (id: string): string | null => reasonOf(`query.toolbar.${id}`);
    expect(reason('run')).toBeNull();
    expect(byTestId('query.toolbar.cancel')).toBeNull();
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => reason('run') === 'Wait for the run to finish, or cancel it');
    expect(inert('query.toolbar.cancel')).toBe(false);
    await app.shell.commands.execute('query.cancel', { tabId: tab.id });
    await until(() => byTestId('query.toolbar.cancel') === null);
    expect(reason('run')).toBeNull();
  });
});
