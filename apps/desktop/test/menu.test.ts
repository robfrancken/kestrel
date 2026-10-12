import type { MenuModel } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { buildMenuTemplate, type TemplateItem } from '../src/main/menu-template';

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

  it('builds a usable menu from an empty model (before the renderer sends one)', () => {
    const template = buildMenuTemplate(
      { menus: [] },
      { platform: 'darwin', appName: 'App', dispatch: () => undefined },
    );
    expect(template.map((item) => item.label ?? item.role)).toEqual(['App', 'editMenu', 'windowMenu']);
  });
});
