import { describe, expect, it, vi } from 'vitest';

import { appFeature } from '#app/shell/app-feature';
import { buildRegistry } from '#app/shell/registry';
import { createCommands } from '../commands';
import { createContextKeys } from '../context-keys';
import { buildKeymap } from '../keybindings';
import { buildMenuModel, createMenuSync } from '../menu';
import type { PaneCommandDeps } from '#app/shell/split/commands';
import type { ShellTabs } from '#app/shell/tabs/service';

const registry = buildRegistry([
  appFeature({
    tabs: { canReopen: () => false } as unknown as ShellTabs,
    togglePanel: () => undefined,
    hasPanel: () => false,
    openPalette: () => undefined,
    newWindow: () => undefined,
    toggleTheme: () => Promise.resolve(),
    applets: [],
    switchApplet: () => undefined,
    isHome: () => false,
    showHome: () => undefined,
    switchByKey: (change) => change(),
    closeWindow: () => Promise.resolve(),
    openExternal: () => Promise.resolve(),
    execute: () => Promise.resolve(),
    // No connection: the pane commands are disabled.
    panes: {
      workspace: { activeBucket: null, activePane: null, activeTab: null },
    } as unknown as PaneCommandDeps,
  }),
  {
    id: 'x',
    menus: [
      { menu: 'app.query', command: 'missing.command' },
      { menu: 'app.help', command: 'x.help', title: 'x.helpTitle' },
      { menu: 'app.edit', command: 'x.find', group: '9-find' },
    ],
    commands: [
      { id: 'x.help', title: 'x.t', when: () => false, run: () => undefined },
      { id: 'x.find', title: 'x.find', keybinding: { key: 'Mod+F' }, editorKey: true, run: () => undefined },
    ],
  },
]);
const context = createContextKeys('darwin', (id) => registry.commands.has(id));
const commands = createCommands(registry, context.view);
const keymap = buildKeymap(
  [...registry.commands.values()].map((c) => ({ commandId: c.id, spec: c.keybinding })),
  {},
  'darwin',
);
const model = buildMenuModel({
  registry,
  commands,
  keymap,
  context: context.view,
  platform: 'darwin',
  t: (k) => `<${k}>`,
});

describe('the native menu model', () => {
  it('builds app menus with roles, groups, translated labels and accelerators', () => {
    const edit = model.menus.find((m) => m.id === 'app.edit');
    expect(edit?.items.slice(0, 3)).toEqual([
      { type: 'role', role: 'undo' },
      { type: 'role', role: 'redo' },
      { type: 'separator' },
    ]);
    const view = model.menus.find((m) => m.id === 'app.view');
    expect(view?.label).toBe('<shell.menu.view>');
    expect(view?.items[0]).toEqual({
      type: 'command',
      commandId: 'app.commandPalette',
      label: '<shell.command.commandPalette>',
      accelerator: 'CmdOrCtrl+K',
      enabled: true,
    });
    // Palette, layout and theme, then zoom and full screen (hunt 5, F6).
    expect(view?.items.filter((i) => i.type === 'separator')).toHaveLength(4);
  });

  it('ends View with Actual Size, Zoom In, Zoom Out and full screen on every platform (hunt 5, F6)', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      const view = buildMenuModel({
        registry,
        commands,
        keymap,
        context: context.view,
        platform,
        t: (k) => k,
      }).menus.find((m) => m.id === 'app.view')?.items;
      expect(view?.slice(-6), platform).toEqual([
        { type: 'separator' },
        { type: 'role', role: 'resetZoom' },
        { type: 'role', role: 'zoomIn' },
        { type: 'role', role: 'zoomOut' },
        { type: 'separator' },
        { type: 'role', role: 'togglefullscreen' },
      ]);
    }
  });

  it('ends the macOS Window menu with Bring All to Front, which the window list follows (hunt 5, F4)', () => {
    const window = (platform: 'darwin' | 'win32') =>
      buildMenuModel({ registry, commands, keymap, context: context.view, platform, t: (k) => k }).menus.find(
        (m) => m.id === 'app.window',
      )?.items;
    expect(window('darwin')?.slice(-2)).toEqual([{ type: 'separator' }, { type: 'role', role: 'front' }]);
    expect(window('win32')).not.toContainEqual({ type: 'role', role: 'front' });
  });

  it('hides entries for unregistered commands and empty menus, and disables commands whose when fails', () => {
    expect(model.menus.find((m) => m.id === 'app.query')).toBeUndefined();
    expect(model.menus.find((m) => m.id === 'app.help')?.items).toContainEqual({
      type: 'command',
      commandId: 'x.help',
      label: '<x.helpTitle>',
      accelerator: null,
      enabled: false,
    });
  });

  it('fills a command title with its params', () => {
    const withParams = buildRegistry([
      {
        id: 'y',
        menus: [{ menu: 'app.help', command: 'y.go' }],
        commands: [{ id: 'y.go', title: 'y.goTo', titleParams: { place: 'Labs' }, run: () => undefined }],
      },
    ]);
    const built = buildMenuModel({
      registry: withParams,
      commands: createCommands(withParams, context.view),
      keymap,
      context: context.view,
      platform: 'darwin',
      t: (k, params) => `<${k}${params ? ` ${JSON.stringify(params)}` : ''}>`,
    });
    expect(built.menus.find((m) => m.id === 'app.help')?.items).toContainEqual(
      expect.objectContaining({ commandId: 'y.go', label: '<y.goTo {"place":"Labs"}>' }),
    );
  });

  it('fills the Help menu: documentation, shortcuts and reporting an issue (APP-5)', () => {
    const help = model.menus.find((m) => m.id === 'app.help')?.items ?? [];
    const ids = help.flatMap((i) => (i.type === 'command' ? [i.commandId] : []));
    expect(ids).toEqual(expect.arrayContaining(['app.openDocs', 'app.showShortcuts', 'app.reportIssue']));
  });

  it('adds Quit to File and About to Help on Windows and Linux only; macOS has them in the app menu', () => {
    const build = (platform: 'darwin' | 'win32' | 'linux') =>
      buildMenuModel({ registry, commands, keymap, context: context.view, platform, t: (k) => k });
    for (const platform of ['win32', 'linux'] as const) {
      const menus = build(platform).menus;
      expect(menus.find((m) => m.id === 'app.file')?.items.at(-1), platform).toEqual({
        type: 'role',
        role: 'quit',
      });
      expect(menus.find((m) => m.id === 'app.help')?.items.at(-1), platform).toEqual({
        type: 'role',
        role: 'about',
      });
    }
    const mac = build('darwin').menus.flatMap((m) => m.items);
    expect(mac).not.toContainEqual({ type: 'role', role: 'quit' });
    expect(mac).not.toContainEqual({ type: 'role', role: 'about' });
  });

  it("follows the user's rebound shortcuts, and gives a chord Electron cannot express no accelerator", () => {
    const build = (overrides: Record<string, { key: string } | null>) => {
      const rebound = buildKeymap(
        [...registry.commands.values()].map((c) => ({ commandId: c.id, spec: c.keybinding })),
        overrides,
        'darwin',
      );
      const menus = buildMenuModel({
        registry,
        commands,
        keymap: rebound,
        context: context.view,
        platform: 'darwin',
        t: (k) => k,
      }).menus;
      return menus
        .flatMap((m) => m.items)
        .find((i) => i.type === 'command' && i.commandId === 'app.commandPalette');
    };
    expect(build({ 'app.commandPalette': { key: 'Mod+Alt+J' } })).toMatchObject({
      accelerator: 'CmdOrCtrl+Alt+J',
    });
    expect(build({ 'app.commandPalette': { key: 'Mod+ß' } })).toMatchObject({ accelerator: null });
    expect(build({ 'app.commandPalette': null })).toMatchObject({ accelerator: null });
  });

  // Hunt 5, F9: the menu showed no shortcut for Find, Replace, Add next occurrence and Toggle comment.
  it('shows an editor-owned key without registering it, so the native menu never takes the key from the editor', () => {
    const items = model.menus.flatMap((m) => m.items);
    expect(items.find((i) => i.type === 'command' && i.commandId === 'x.find')).toMatchObject({
      accelerator: 'CmdOrCtrl+F',
      registerAccelerator: false,
    });
    expect(
      items.find((i) => i.type === 'command' && i.commandId === 'app.commandPalette'),
    ).not.toHaveProperty('registerAccelerator');
  });

  it('sends at most every 100 ms, and only when the model changed', () => {
    vi.useFakeTimers();
    const send = vi.fn();
    let version = 1;
    const sync = createMenuSync(
      () => ({ menus: [{ id: 'app.file', label: String(version), items: [] }] }),
      send,
    );
    sync.schedule();
    sync.schedule();
    vi.advanceTimersByTime(100);
    sync.schedule();
    vi.advanceTimersByTime(100);
    expect(send).toHaveBeenCalledTimes(1);
    version = 2;
    sync.schedule();
    vi.advanceTimersByTime(100);
    expect(send).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
