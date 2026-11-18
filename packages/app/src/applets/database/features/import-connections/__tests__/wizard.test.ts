import { afterEach, describe, expect, it, vi } from 'vitest';

import { primaryButtons } from '#app/shared/components/__tests__/buttons';
import { byTestId, mountTestApp, settle, waitFor, type TestApp } from '#app/shell/__tests__/harness';
import feature from '../feature';
import catalog from '../locales/en.json';

// The import wizard end to end on the mock core (WP 2.8 acceptance criterion 4).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function openWizard(scenario: 'default' | 'errors' = 'default'): Promise<TestApp> {
  app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog], scenario });
  await app.shell.featureContext.commands.execute('connections.importExternal');
  await waitFor('import-connections.wizard');
  await waitFor('import-connections.source.tableplus');
  return app;
}

/** The primary (`default`) buttons of the wizard, which has one confirming action per step. */
const primaries = (): string[] =>
  primaryButtons(byTestId('import-connections.wizard')).map((b) => b.getAttribute('data-testid') ?? '');

const click = async (id: string): Promise<void> => {
  const element = await waitFor(id);
  element.click();
  await settle();
};

describe('import wizard', () => {
  it('registers connections.importExternal', async () => {
    app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
    expect(app.shell.featureContext.commands.exists('connections.importExternal')).toBe(true);
  });

  // The start page's "Bring your connections" list (start-page redesign) comes from here, through commands.
  it('tells other features which apps it found, by name, through importConnections.detect', async () => {
    app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
    const sources = await app.shell.featureContext.commands.execute('importConnections.detect');
    expect(sources).toEqual([
      { source: 'tableplus', name: 'TablePlus', status: 'found', found: true, count: 3 },
      { source: 'dbeaver', name: 'DBeaver', status: 'notFound', found: false, count: null },
      { source: 'beekeeper', name: 'Beekeeper Studio', status: 'found', found: true, count: 1 },
      { source: 'sequelAce', name: 'Sequel Ace', status: 'chooseFile', found: false, count: null },
    ]);
  });

  it('opens straight at one app’s connections when connections.importExternal names it', async () => {
    app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
    await app.shell.featureContext.commands.execute('connections.importExternal', { source: 'tableplus' });
    await waitFor('import-connections.candidate.tp-1');
    expect(byTestId('import-connections.step')?.textContent).toContain('Step 2 of 5');
  });

  it('lists the detected sources with counts, and offers "choose file…" for every source', async () => {
    await openWizard();
    expect(byTestId('import-connections.source.tableplus')?.textContent).toContain('3 connections');
    expect(byTestId('import-connections.source.dbeaver')?.textContent).toContain('Not found');
    for (const source of ['tableplus', 'dbeaver', 'beekeeper'])
      expect(byTestId(`import-connections.chooseFile.${source}`)).not.toBeNull();
    // A source whose file the user chooses is its own Browse button (ROB-130).
    expect(byTestId('import-connections.chooseFile.sequelAce')).toBeNull();
  });

  it('offers Import from an app whose file the user chooses, says where it usually is, and reads the choice', async () => {
    await openWizard();
    const button = byTestId('import-connections.source.sequelAce');
    expect(button?.textContent?.trim()).toBe('Import from Sequel Ace…');
    expect(button?.hasAttribute('disabled')).toBe(false);
    expect(byTestId('import-connections.source.sequelAce.hint')?.textContent).toContain(
      'com.sequel-ace.sequel-ace',
    );
    button?.click();
    const input = (await waitFor('shell.dialog.input')) as HTMLInputElement;
    input.value = '/tmp/Favorites.plist';
    input.dispatchEvent(new Event('input'));
    await click('shell.dialog.confirm');
    await waitFor('import-connections.candidate.sa-1');
    expect(byTestId('import-connections.step')?.textContent).toContain('Step 2 of 5');
  });

  it('opens the file dialog at once when connections.importExternal names an app whose file the user chooses', async () => {
    app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
    Object.assign(app.shell.featureContext.platform, { isElectron: true });
    const openFile = vi
      .spyOn(app.shell.featureContext.platform, 'openFile')
      .mockResolvedValue(['/Users/ada/Favorites.plist']);
    await app.shell.featureContext.commands.execute('connections.importExternal', { source: 'sequelAce' });
    await waitFor('import-connections.candidate.sa-1');
    expect(openFile).toHaveBeenCalledOnce();
  });

  it('says why a source it found is unavailable, and reading it again shows the error', async () => {
    await openWizard('errors');
    const button = byTestId('import-connections.source.beekeeper');
    expect(button?.textContent).toContain("app.db didn't answer within 5 seconds");
    expect(button?.hasAttribute('disabled')).toBe(false);
    button?.click();
    expect((await waitFor('import-connections.error')).textContent).toContain("didn't answer");
  });

  it('walks every step and imports, with a correct summary and a refreshed connections store', async () => {
    const opened = await openWizard();
    await click('import-connections.source.tableplus');

    // Step 2: candidates with checkboxes, engine, host and warnings; unsupported ones disabled with the reason.
    await waitFor('import-connections.candidate.tp-1');
    expect(primaries()).toEqual(['import-connections.next']);
    expect(byTestId('import-connections.cancel')?.getAttribute('data-variant')).toBe('secondary');
    expect(byTestId('import-connections.candidate.tp-1')?.textContent).toContain('analytics.example.com');
    expect(byTestId('import-connections.candidate.tp-2')?.textContent).toContain('keychain');
    expect(byTestId('import-connections.candidate.tp-2')?.querySelector('ul.text-warning')).not.toBeNull();
    const redis = byTestId('import-connections.candidate.tp-3.check');
    expect(redis?.hasAttribute('disabled') || redis?.getAttribute('data-disabled') !== null).toBe(true);
    expect(byTestId('import-connections.candidate.tp-3')?.textContent).toContain('not supported');
    await click('import-connections.candidate.tp-2.check');
    await click('import-connections.next');

    // Step 3: TablePlus can't import passwords; say why instead of offering it.
    await waitFor('import-connections.passwords');
    expect(byTestId('import-connections.passwords.toggle')).toBeNull();
    expect(byTestId('import-connections.passwords')?.textContent).toContain("your system's secret storage");
    await click('import-connections.next');

    // Step 4: the target group.
    await waitFor('import-connections.group');
    expect(primaries()).toEqual(['import-connections.import']);
    await click('import-connections.import');

    // Step 5: the summary.
    const summary = await waitFor('import-connections.summary');
    expect(primaries()).toEqual(['import-connections.done']);
    expect(summary.textContent).toContain('Imported 1 connection');
    expect(summary.textContent).toContain('Analytics');
    expect(byTestId('import-connections.summary.needPassword')?.textContent).toContain('Analytics');
    expect(opened.shell.connections.connections.some((c) => c.name === 'Analytics')).toBe(true);
    expect(opened.shell.connections.groups.some((g) => g.name === 'TablePlus')).toBe(true);

    await click('import-connections.done');
    expect(byTestId('import-connections.wizard')).toBeNull();
  });

  it('says why Next is disabled while no connection is selected', async () => {
    await openWizard();
    await click('import-connections.source.tableplus');
    await waitFor('import-connections.candidate.tp-1');
    const reason = (): string | null =>
      byTestId('import-connections.next.reason')?.textContent?.trim() ?? null;
    expect(reason()).toBeNull();
    await click('import-connections.candidate.tp-1.check');
    await click('import-connections.candidate.tp-2.check');
    expect(byTestId('import-connections.next')?.hasAttribute('disabled')).toBe(true);
    expect(reason()).toBe('Select at least one connection to import');
    await click('import-connections.candidate.tp-1.check');
    expect(reason()).toBeNull();
    expect(byTestId('import-connections.next')?.hasAttribute('disabled')).toBe(false);
  });

  it('chooses a file through a path prompt in the browser, and shows a read error', async () => {
    await openWizard();
    byTestId('import-connections.chooseFile.dbeaver')?.click();
    const input = (await waitFor('shell.dialog.input')) as HTMLInputElement;
    input.value = '/tmp/data-sources.json';
    input.dispatchEvent(new Event('input'));
    await click('shell.dialog.confirm');
    expect((await waitFor('import-connections.error')).textContent).toMatch(/dbeaver/i);
  });

  it('chooses a file through the open dialog in the desktop app, which grants it to the core (ROB-99)', async () => {
    const opened = await openWizard();
    Object.assign(opened.shell.featureContext.platform, { isElectron: true });
    const openFile = vi
      .spyOn(opened.shell.featureContext.platform, 'openFile')
      .mockResolvedValue(['/tmp/data-sources.json']);
    byTestId('import-connections.chooseFile.dbeaver')?.click();
    await settle(30);
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ grant: 'import' }));
  });
});
