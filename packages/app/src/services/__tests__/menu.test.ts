import { describe, expect, it, vi } from 'vitest';

import { appFeature } from '../../shell/app-feature';
import { buildRegistry } from '../../shell/registry';
import { createCommands } from '../commands';
import { createContextKeys } from '../context-keys';
import { buildKeymap } from '../keybindings';
import { buildMenuModel, createMenuSync } from '../menu';
import type { ShellTabs } from '../tabs';

const registry = buildRegistry([
  appFeature({
    tabs: {} as ShellTabs,
    togglePanel: () => undefined,
    openPalette: () => undefined,
    newWindow: () => undefined,
    toggleTheme: () => Promise.resolve(),
    applets: [],
    switchApplet: () => undefined,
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
      accelerator: 'CmdOrCtrl+Shift+P',
      enabled: true,
    });
    expect(view?.items.filter((i) => i.type === 'separator')).toHaveLength(2);
  });

  it('hides entries for unregistered commands and empty menus, and disables commands whose when fails', () => {
    expect(model.menus.find((m) => m.id === 'app.query')).toBeUndefined();
    expect(model.menus.find((m) => m.id === 'app.help')?.items).toEqual([
      { type: 'command', commandId: 'x.help', label: '<x.helpTitle>', accelerator: null, enabled: false },
    ]);
  });

  it('gives editor-owned keys no accelerator, so the native menu never takes the key from the editor', () => {
    const find = model.menus.find((m) => m.id === 'app.edit')?.items.find((i) => i.type === 'command');
    expect(find).toMatchObject({ commandId: 'x.find', accelerator: null });
    expect(keymap.chordFor('x.find')).not.toBeNull();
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
