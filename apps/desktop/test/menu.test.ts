import type { MenuModel } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createMenuController } from '../src/main/menu';
import { buildMenuTemplate, type TemplateItem } from '../src/main/menu-template';

// The menu controller builds Electron menus: record them instead. Its own labels come from strings.ts, here a table
// the refresh test switches.
const fake: { applicationMenus: TemplateItem[][]; labels: Record<string, string> } = vi.hoisted(() => ({
  applicationMenus: [],
  labels: { 'menu.settings': 'Settings…' },
}));
vi.mock('electron', () => ({
  Menu: {
    buildFromTemplate: (template: TemplateItem[]) => ({ template }),
    setApplicationMenu: (menu: { template: TemplateItem[] }) =>
      void fake.applicationMenus.push(menu.template),
    getApplicationMenu: () => null,
  },
}));
vi.mock('../src/main/strings', () => ({ t: (key: string) => fake.labels[key] ?? key }));

const model: MenuModel = {
  menus: [
    {
      id: 'app.file',
      label: 'File',
      items: [
        {
          type: 'command',
          commandId: 'app.newWindow',
          label: 'New Window',
          accelerator: 'CmdOrCtrl+Shift+N',
          enabled: true,
        },
        { type: 'separator' },
        {
          type: 'command',
          commandId: 'query.run',
          label: 'Run',
          accelerator: null,
          enabled: false,
          args: { all: true },
        },
        {
          type: 'submenu',
          label: 'Recent',
          items: [
            {
              type: 'command',
              commandId: 'recent.open',
              label: 'db.sqlite',
              accelerator: null,
              enabled: true,
            },
          ],
        },
      ],
    },
    {
      id: 'app.edit',
      label: 'Edit',
      items: [
        { type: 'role', role: 'copy' },
        { type: 'role', role: 'paste' },
      ],
    },
  ],
};

const labels = (items: TemplateItem[]): (string | undefined)[] =>
  items.map((item) => item.label ?? item.role);
/** Clicks a template item the way Electron would, minus the window and event it passes. */
const click = (item: TemplateItem | undefined): void => (item?.click as (() => void) | undefined)?.();
const sub = (item: TemplateItem | undefined): TemplateItem[] => (item?.submenu ?? []) as TemplateItem[];

describe('buildMenuTemplate', () => {
  it('starts the macOS menu with the app menu: About, Settings, Services, Hide and Quit', () => {
    const template = buildMenuTemplate(model, {
      platform: 'darwin',
      appName: 'App',
      dispatch: () => undefined,
    });
    expect(template[0]?.label).toBe('App');
    const appMenu = sub(template[0]);
    expect(appMenu.map((item) => item.role ?? item.id ?? item.type)).toEqual([
      'about',
      'separator',
      'settings.open',
      'separator',
      'services',
      'separator',
      'hide',
      'hideOthers',
      'unhide',
      'separator',
      'quit',
    ]);
    expect(appMenu.find((item) => item.id === 'settings.open')?.accelerator).toBe('CmdOrCtrl+,');
  });

  it("gives the macOS Settings item the user's shortcut from the model, and the default when the model has none", () => {
    const settingsWith = (accelerator: string | null): MenuModel => ({
      menus: [
        ...model.menus,
        {
          id: 'app.window',
          label: 'Window',
          items: [
            {
              type: 'submenu',
              label: 'More',
              items: [
                {
                  type: 'command',
                  commandId: 'settings.open',
                  label: 'Settings',
                  accelerator,
                  enabled: true,
                },
              ],
            },
          ],
        },
      ],
    });
    const settings = (from: MenuModel) =>
      sub(buildMenuTemplate(from, { platform: 'darwin', appName: 'App', dispatch: () => undefined })[0]).find(
        (item) => item.id === 'settings.open',
      );
    expect(settings(settingsWith('CmdOrCtrl+Alt+S'))?.accelerator).toBe('CmdOrCtrl+Alt+S');
    // Unbound, or bound to a chord Electron can't express: no accelerator rather than the old one.
    expect(settings(settingsWith(null))).not.toHaveProperty('accelerator');
    expect(settings({ menus: [] })?.accelerator).toBe('CmdOrCtrl+,');
  });

  it('adds Install and Uninstall Command-Line Tool to the macOS app menu, handled by the main process', () => {
    const dispatch = vi.fn();
    const install = vi.fn();
    const uninstall = vi.fn();
    const template = buildMenuTemplate(model, {
      platform: 'darwin',
      appName: 'App',
      dispatch,
      commandLineTool: { installLabel: 'Install', uninstallLabel: 'Uninstall', install, uninstall },
    });
    const appMenu = sub(template[0]);
    expect(appMenu.map((item) => item.role ?? item.id ?? item.type).slice(2, 7)).toEqual([
      'settings.open',
      'separator',
      'app.cli.install',
      'app.cli.uninstall',
      'separator',
    ]);
    click(appMenu.find((item) => item.id === 'app.cli.install'));
    click(appMenu.find((item) => item.id === 'app.cli.uninstall'));
    expect(install).toHaveBeenCalledOnce();
    expect(uninstall).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();
    for (const platform of ['win32', 'linux'] as const) {
      const other = buildMenuTemplate(model, {
        platform,
        appName: 'App',
        dispatch,
        commandLineTool: { installLabel: 'Install', uninstallLabel: 'Uninstall', install, uninstall },
      });
      expect(JSON.stringify(other)).not.toContain('app.cli');
    }
  });

  it('has no app menu on Windows and Linux', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const template = buildMenuTemplate(model, { platform, appName: 'App', dispatch: () => undefined });
      expect(labels(template)).toEqual(['File', 'Edit']);
    }
  });

  it('maps commands with their accelerators, enabled state, and clicks to dispatch with args', () => {
    const dispatch = vi.fn();
    const template = buildMenuTemplate(model, { platform: 'linux', appName: 'App', dispatch });
    const file = sub(template[0]);
    expect(file[0]).toMatchObject({
      id: 'app.newWindow',
      label: 'New Window',
      accelerator: 'CmdOrCtrl+Shift+N',
      enabled: true,
    });
    expect(file[1]).toEqual({ type: 'separator' });
    expect(file[2]).toMatchObject({ id: 'query.run', enabled: false });
    expect(file[2]).not.toHaveProperty('accelerator');
    click(file[2]);
    expect(dispatch).toHaveBeenCalledWith('query.run', { all: true });
    const recent = sub(file[3]);
    expect(file[3]?.label).toBe('Recent');
    click(recent[0]);
    expect(dispatch).toHaveBeenLastCalledWith('recent.open', undefined);
  });

  it('keeps known Electron roles and drops unknown ones', () => {
    const withBadRole: MenuModel = {
      menus: [
        {
          id: 'app.edit',
          label: 'Edit',
          items: [
            { type: 'role', role: 'copy' },
            { type: 'role', role: 'rm -rf' },
          ],
        },
      ],
    };
    const template = buildMenuTemplate(withBadRole, {
      platform: 'linux',
      appName: 'App',
      dispatch: () => undefined,
    });
    expect(sub(template[0])).toEqual([{ role: 'copy' }]);
  });

  it('adds a standard Edit menu when the model has none, so text fields keep copy and paste', () => {
    const template = buildMenuTemplate(
      { menus: [model.menus[0]!] },
      { platform: 'darwin', appName: 'App', dispatch: () => undefined },
    );
    const edit = template.find((item) => item.role === 'editMenu');
    expect(edit).toBeDefined();
  });

  // Hunt 5, F9: Find, Replace, Add next occurrence and Toggle comment showed no shortcut.
  it('shows an editor key the model leaves to the page without registering it', () => {
    const editorKey: MenuModel = {
      menus: [
        {
          id: 'app.edit',
          label: 'Edit',
          items: [
            {
              type: 'command',
              commandId: 'query.find',
              label: 'Find',
              accelerator: 'CmdOrCtrl+F',
              enabled: true,
              registerAccelerator: false,
            },
          ],
        },
      ],
    };
    const edit = sub(
      buildMenuTemplate(editorKey, { platform: 'linux', appName: 'App', dispatch: () => undefined })[0],
    );
    expect(edit[0]).toMatchObject({
      id: 'query.find',
      accelerator: 'CmdOrCtrl+F',
      registerAccelerator: false,
    });
    expect(
      sub(buildMenuTemplate(model, { platform: 'linux', appName: 'App', dispatch: () => undefined })[0])[0],
    ).not.toHaveProperty('registerAccelerator');
  });

  // Hunt 5, F4: with role 'window', macOS lists the open windows in the Window menu.
  it('makes the model’s Window menu the macOS window menu', () => {
    const withWindow: MenuModel = {
      menus: [{ id: 'app.window', label: 'Window', items: [{ type: 'role', role: 'minimize' }] }],
    };
    const window = (platform: NodeJS.Platform) =>
      buildMenuTemplate(withWindow, { platform, appName: 'App', dispatch: () => undefined }).find(
        (item) => item.label === 'Window',
      );
    expect(window('darwin')).toMatchObject({ role: 'window', submenu: [{ role: 'minimize' }] });
    expect(window('linux')).not.toHaveProperty('role');
  });

  // Hunt 5, F6: Zoom In's own key is ⌘+ (⇧⌘= on most keyboards); ⌘= zooms in too, as in browsers.
  it('adds a hidden ⌘= beside Zoom In', () => {
    const withZoom: MenuModel = {
      menus: [{ id: 'app.view', label: 'View', items: [{ type: 'role', role: 'zoomIn' }] }],
    };
    const view = sub(
      buildMenuTemplate(withZoom, { platform: 'linux', appName: 'App', dispatch: () => undefined })[0],
    );
    expect(view).toEqual([
      { role: 'zoomIn' },
      { role: 'zoomIn', accelerator: 'CommandOrControl+=', visible: false },
    ]);
  });

  // Hunt 5, design question 4: the Mac convention is Settings in the app menu alone.
  it('keeps Settings out of the macOS File menu, which the app menu has, with the user’s shortcut', () => {
    const withSettings: MenuModel = {
      menus: [
        {
          id: 'app.file',
          label: 'File',
          items: [
            { type: 'command', commandId: 'app.newWindow', label: 'New', accelerator: null, enabled: true },
            { type: 'separator' },
            {
              type: 'command',
              commandId: 'settings.open',
              label: 'Open settings',
              accelerator: 'CmdOrCtrl+Alt+S',
              enabled: true,
            },
            { type: 'separator' },
            { type: 'command', commandId: 'app.closeTab', label: 'Close', accelerator: null, enabled: true },
          ],
        },
      ],
    };
    const build = (platform: NodeJS.Platform) =>
      buildMenuTemplate(withSettings, { platform, appName: 'App', dispatch: () => undefined });
    const mac = build('darwin');
    const file = (template: TemplateItem[]) =>
      sub(template.find((item) => item.label === 'File')).map((item) => item.id ?? item.type);
    expect(file(mac)).toEqual(['app.newWindow', 'separator', 'app.closeTab']);
    expect(sub(mac[0]).find((item) => item.id === 'settings.open')?.accelerator).toBe('CmdOrCtrl+Alt+S');
    expect(file(build('win32'))).toEqual([
      'app.newWindow',
      'separator',
      'settings.open',
      'separator',
      'app.closeTab',
    ]);
  });

  it('builds a usable menu from an empty model (before the renderer sends one)', () => {
    const template = buildMenuTemplate(
      { menus: [] },
      { platform: 'darwin', appName: 'App', dispatch: () => undefined },
    );
    expect(template.map((item) => item.label ?? item.role)).toEqual(['App', 'editMenu', 'windowMenu']);
  });
});

describe('createMenuController.refresh', () => {
  /** A window as far as the controller uses it: its menu bar, focus and webContents. */
  function fakeWindow() {
    const menus: TemplateItem[][] = [];
    return {
      menus,
      window: {
        setMenu: (menu: { template: TemplateItem[] }) => void menus.push(menu.template),
        isFocused: () => true,
        isDestroyed: () => false,
        webContents: { send: () => undefined },
      } as unknown as Electron.BrowserWindow,
    };
  }
  const settingsLabel = (template: TemplateItem[] | undefined): string | undefined =>
    sub(template?.[0]).find((item) => item.id === 'settings.open')?.label;

  it("refresh rebuilds the app menu and each window's menu with the new Settings label", () => {
    fake.labels = { 'menu.settings': 'Settings…', 'cli.install': 'Install Command-Line Tool…' };
    const tool = {
      get installLabel() {
        return fake.labels['cli.install'] ?? '';
      },
      uninstallLabel: 'Uninstall',
      install: () => Promise.resolve(),
      uninstall: () => Promise.resolve(),
    };
    const mac = createMenuController({ platform: 'darwin', appName: 'App', commandLineTool: tool });
    const one = fakeWindow();
    mac.setModel('w1', one.window, model);
    expect(settingsLabel(fake.applicationMenus.at(-1))).toBe('Settings…');

    const linux = createMenuController({ platform: 'linux', appName: 'App' });
    const a = fakeWindow();
    const b = fakeWindow();
    linux.windowCreated('a', a.window);
    linux.setModel('b', b.window, model);

    fake.labels = {
      'menu.settings': 'Einstellungen…',
      'cli.install': 'Befehlszeilenwerkzeug installieren…',
    };
    mac.refresh();
    const appMenu = fake.applicationMenus.at(-1);
    expect(settingsLabel(appMenu)).toBe('Einstellungen…');
    expect(sub(appMenu?.[0]).find((item) => item.id === 'app.cli.install')?.label).toBe(
      'Befehlszeilenwerkzeug installieren…',
    );
    // The window's own model is kept: its File menu is still there.
    expect(labels(appMenu ?? [])).toContain('File');

    linux.refresh();
    expect(labels(a.menus.at(-1) ?? [])).toEqual(labels(a.menus[0] ?? []));
    expect(labels(b.menus.at(-1) ?? [])).toEqual(['File', 'Edit']);
    expect(a.menus).toHaveLength(2);
    expect(b.menus).toHaveLength(2);
    // A closed window isn't rebuilt.
    linux.windowClosed('a');
    linux.refresh();
    expect(a.menus).toHaveLength(2);
    expect(b.menus).toHaveLength(3);
  });

  it('refresh on macOS before any window sent a model rebuilds the bare app menu', () => {
    fake.labels = { 'menu.settings': 'Settings…' };
    const mac = createMenuController({ platform: 'darwin', appName: 'App' });
    fake.labels = { 'menu.settings': 'Réglages…' };
    mac.refresh();
    expect(settingsLabel(fake.applicationMenus.at(-1))).toBe('Réglages…');
  });
});
