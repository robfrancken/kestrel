import { afterEach, describe, expect, it } from 'vitest';

import { menuCommands, menuModel, modelMenu } from '#app/shell/__tests__/harness';
import { mountSites, settle, showSites, type TestApp } from './helpers';

// The native menu per applet (hunt 5, design question 3; docs/superpowers/coordinator/proposal-menus-per-applet.md):
// while {applet.sites} is on screen, File, View and its own Site menu carry its items, and nothing of them shows
// elsewhere.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the native menu while {applet.sites} is on screen', () => {
  it('has a Site menu, Add a site… in File and Show site logs in View', async () => {
    app = await mountSites();
    await showSites(app);
    const model = menuModel(app);
    expect(modelMenu(model, 'app.query')?.label).toBe('Site');
    expect([...menuCommands(model, 'app.query').keys()]).toEqual([
      'sites.toggle',
      'sites.restart',
      'sites.openInBrowser',
      'sites.openInEditor',
      'sites.openDatabase',
      'sites.tinker',
      'sites.showBranchRuns',
      'sites.removeBranch',
    ]);
    expect(menuCommands(model, 'app.file').get('sites.add')).toMatchObject({
      accelerator: 'CmdOrCtrl+N',
      enabled: true,
    });
    expect(menuCommands(model, 'app.view').has('sites.showLogs')).toBe(true);
  });

  it('turns off Remove branch site… while the site on screen isn’t a branch site', async () => {
    app = await mountSites();
    await showSites(app);
    expect(menuCommands(menuModel(app), 'app.query').get('sites.removeBranch')?.enabled).toBe(false);
  });

  it('shows none of its items in another applet', async () => {
    app = await mountSites();
    await showSites(app);
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle();
    const model = menuModel(app);
    const ids = model.menus.flatMap((menu) => [...menuCommands(model, menu.id).keys()]);
    expect(ids.filter((id) => id.startsWith('sites.'))).toEqual([]);
    expect(modelMenu(model, 'app.query')?.label).toBe('Query');
  });
});
