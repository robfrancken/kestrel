import { afterEach, describe, expect, it } from 'vitest';

import { menuCommands, menuModel, modelMenu } from '#app/shell/__tests__/harness';
import { mountCode, openScratchpad, settle, showCode, type TestApp } from './helpers';

// The native menu per applet (hunt 5, design question 3; docs/superpowers/coordinator/proposal-menus-per-applet.md):
// while {applet.code} is on screen, File, View and its own Scratchpad menu carry its items, and nothing of them shows
// elsewhere.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const enabled = (menu: Map<string, { enabled: boolean }>, id: string): boolean | undefined =>
  menu.get(id)?.enabled;

describe('the native menu while {applet.code} is on screen', () => {
  it('has a Scratchpad menu, File and View items, and Close scratchpad tab in Close tab’s place', async () => {
    app = await mountCode();
    await showCode(app);
    const model = menuModel(app);
    expect(modelMenu(model, 'app.query')?.label).toBe('Scratchpad');
    expect([...menuCommands(model, 'app.query').keys()]).toEqual([
      'code.run',
      'code.cancel',
      'code.pickFolder',
      'code.configureTarget',
      'code.renameScratchpad',
      'code.deleteScratchpad',
    ]);
    const file = menuCommands(model, 'app.file');
    expect([...file.keys()]).toEqual(
      expect.arrayContaining(['code.newScratchpad', 'code.saveToRepository', 'code.closeTab']),
    );
    expect(file.has('app.closeTab')).toBe(false);
    expect(menuCommands(model, 'app.view').has('code.showRunLog')).toBe(true);
  });

  it('turns off what can’t act: Run, Close scratchpad tab and Rename until a scratchpad is open', async () => {
    app = await mountCode();
    await showCode(app);
    let model = menuModel(app);
    expect(enabled(menuCommands(model, 'app.query'), 'code.run')).toBe(false);
    expect(enabled(menuCommands(model, 'app.query'), 'code.renameScratchpad')).toBe(false);
    expect(enabled(menuCommands(model, 'app.file'), 'code.closeTab')).toBe(false);
    expect(enabled(menuCommands(model, 'app.file'), 'code.newScratchpad')).toBe(true);
    await openScratchpad(app, 'users');
    model = menuModel(app);
    expect(enabled(menuCommands(model, 'app.query'), 'code.run')).toBe(true);
    expect(enabled(menuCommands(model, 'app.query'), 'code.renameScratchpad')).toBe(true);
    expect(enabled(menuCommands(model, 'app.file'), 'code.closeTab')).toBe(true);
  });

  it('shows none of its items in another applet, which gets Close tab and Query back', async () => {
    app = await mountCode();
    await showCode(app);
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle();
    const model = menuModel(app);
    const ids = model.menus.flatMap((menu) => [...menuCommands(model, menu.id).keys()]);
    expect(ids.filter((id) => id.startsWith('code.'))).toEqual([]);
    expect(menuCommands(model, 'app.file').has('app.closeTab')).toBe(true);
    expect(modelMenu(model, 'app.query')?.label).toBe('Query');
  });
});
