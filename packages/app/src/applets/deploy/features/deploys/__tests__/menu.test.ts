import { afterEach, describe, expect, it } from 'vitest';

import { menuCommands, menuModel, modelMenu } from '#app/shell/__tests__/harness';
import { mountDeploy, settle, showDeploy, type TestApp } from './helpers';

// The native menu per applet (hunt 5, design question 3; docs/superpowers/coordinator/proposal-menus-per-applet.md):
// while {applet.deploy} is on screen, its own Deploy menu carries its verbs, and nothing of them shows elsewhere.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the native menu while {applet.deploy} is on screen', () => {
  it('has a Deploy menu with its verbs', async () => {
    app = await mountDeploy();
    await showDeploy(app);
    const model = menuModel(app);
    expect(modelMenu(model, 'app.query')?.label).toBe('Deploy');
    expect([...menuCommands(model, 'app.query').keys()]).toEqual([
      'deploy.deploy',
      'deploy.cancel',
      'deploy.discardPlan',
      'deploy.rollback',
      'deploy.runChecks',
    ]);
    expect(menuCommands(model, 'app.query').get('deploy.deploy')?.accelerator).toBe('CmdOrCtrl+Shift+D');
  });

  it('turns off Cancel deploy and Discard plan while nothing runs, and keeps Deploy… on', async () => {
    app = await mountDeploy();
    await showDeploy(app);
    const menu = menuCommands(menuModel(app), 'app.query');
    expect(menu.get('deploy.cancel')?.enabled).toBe(false);
    expect(menu.get('deploy.discardPlan')?.enabled).toBe(false);
    expect(menu.get('deploy.deploy')?.enabled).toBe(true);
  });

  it('shows none of its items in another applet', async () => {
    app = await mountDeploy();
    await showDeploy(app);
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle();
    const model = menuModel(app);
    const ids = model.menus.flatMap((menu) => [...menuCommands(model, menu.id).keys()]);
    expect(ids.filter((id) => id.startsWith('deploy.'))).toEqual([]);
    expect(modelMenu(model, 'app.query')?.label).toBe('Query');
  });
});
