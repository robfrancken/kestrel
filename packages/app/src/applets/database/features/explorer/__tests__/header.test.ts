import { afterEach, describe, expect, it } from 'vitest';

import { versionLabel } from '../composables/version-label';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  eventually,
  mountExplorer,
  openInExplorer,
  settle,
  waitFor,
  type TestApp,
  useLayoutStub,
} from './helpers';

// The connection header's polish (WP 3.6): a placeholder when no database is chosen, and the engine's name before a
// bare server version.

useLayoutStub();
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('versionLabel', () => {
  it("prefixes the engine's name unless the version already has it", () => {
    expect(versionLabel('9.3.0', 'MySQL')).toBe('MySQL 9.3.0');
    expect(versionLabel('PostgreSQL 17.2', 'PostgreSQL')).toBe('PostgreSQL 17.2');
    expect(versionLabel('11.8.2-MariaDB-ubu2404', 'MariaDB')).toBe('11.8.2-MariaDB-ubu2404');
    expect(versionLabel('3.50.4', null)).toBe('3.50.4');
  });
});

describe('connection header', () => {
  it('shows the engine name before a bare server version', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    const info = app.shell.connections.infos[CONNECTION_IDS.stagingShop];
    if (!info) throw new Error('not open');
    app.shell.connections.opened({ ...info, serverVersion: '9.3.0' });
    await eventually(() =>
      expect(byTestId('explorer.header.version')?.textContent?.trim()).toBe('MySQL 9.3.0'),
    );
  });

  it('asks to choose a database when there is none, and still opens the switcher', async () => {
    app = await mountExplorer();
    await openInExplorer(app, CONNECTION_IDS.stagingShop);
    // A MySQL server with no default schema: the connection opens without a current database.
    const info = app.shell.connections.infos[CONNECTION_IDS.stagingShop];
    if (!info) throw new Error('not open');
    app.shell.workspace.setActiveConnection(null);
    await settle();
    app.shell.connections.opened({ ...info, currentDatabase: null });
    const set = app.shell.workspace.connections.find((c) => c.connectionId === CONNECTION_IDS.stagingShop);
    if (set) set.database = null;
    app.shell.workspace.setActiveConnection(CONNECTION_IDS.stagingShop);
    await settle();
    const button = await waitFor('explorer.header.database');
    await eventually(() => expect(button.textContent).toContain('Choose a database'));
    expect(button.textContent).not.toContain('Database:');
    expect(button.querySelector('[data-testid="explorer.header.noDatabase"]')?.textContent).toContain(
      'Choose a database',
    );
    await click('explorer.header.database');
    await settle();
    await waitFor('explorer.switcher');
  });
});
