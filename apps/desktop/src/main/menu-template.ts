import type { MenuModel, MenuModelItem } from '@suite/contracts';
import type { MenuItemConstructorOptions } from 'electron';

// MenuModel (spec 02 §10) → an Electron menu template (WP 1.8 item 6). Pure, so it is unit-tested without Electron.

export type TemplateItem = MenuItemConstructorOptions;

export interface TemplateOptions {
  platform: NodeJS.Platform;
  appName: string;
  /** Sends a clicked command to the window that owns the menu. */
  dispatch: (commandId: string, args: unknown) => void;
  /** Label of the macOS Settings item. */
  settingsLabel?: string;
  /** macOS: Install and Uninstall Command-Line Tool (CONN-10), which the main process handles itself. */
  commandLineTool?: { installLabel: string; uninstallLabel: string; install(): void; uninstall(): void };
}

/** Electron's menu roles; anything else in a model is dropped rather than passed to Electron. */
const ROLES = new Set<string>([
  'undo',
  'redo',
  'cut',
  'copy',
  'paste',
  'pasteAndMatchStyle',
  'delete',
  'selectAll',
  'reload',
  'forceReload',
  'toggleDevTools',
  'resetZoom',
  'zoomIn',
  'zoomOut',
  'toggleSpellChecker',
  'togglefullscreen',
  'window',
  'minimize',
  'close',
  'help',
  'about',
  'services',
  'hide',
  'hideOthers',
  'unhide',
  'quit',
  'showSubstitutions',
  'toggleSmartQuotes',
  'toggleSmartDashes',
  'toggleTextReplacement',
  'startSpeaking',
  'stopSpeaking',
  'zoom',
  'front',
  'appMenu',
  'fileMenu',
  'editMenu',
  'viewMenu',
  'shareMenu',
  'recentDocuments',
  'toggleTabBar',
  'selectNextTab',
  'selectPreviousTab',
  'showAllTabs',
  'mergeAllWindows',
  'clearRecentDocuments',
  'moveTabToNewWindow',
  'windowMenu',
]);

function toItems(items: MenuModelItem[], dispatch: TemplateOptions['dispatch']): TemplateItem[] {
  return items.flatMap((item): TemplateItem[] => {
    switch (item.type) {
      case 'separator':
        return [{ type: 'separator' }];
      case 'role':
        return ROLES.has(item.role) ? [{ role: item.role as TemplateItem['role'] }] : [];
      case 'submenu':
        return [{ label: item.label, submenu: toItems(item.items, dispatch) }];
      case 'command':
        return [
          {
            id: item.commandId,
            label: item.label,
            enabled: item.enabled,
            ...(item.accelerator ? { accelerator: item.accelerator } : {}),
            click: () => dispatch(item.commandId, item.args),
          },
        ];
    }
  });
}

function cliItems(tool: TemplateOptions['commandLineTool']): TemplateItem[] {
  if (!tool) return [];
  return [
    { id: 'app.cli.install', label: tool.installLabel, click: () => tool.install() },
    { id: 'app.cli.uninstall', label: tool.uninstallLabel, click: () => tool.uninstall() },
    { type: 'separator' },
  ];
}

export function buildMenuTemplate(model: MenuModel, options: TemplateOptions): TemplateItem[] {
  const menus: TemplateItem[] = model.menus.map((menu) => ({
    label: menu.label,
    submenu: toItems(menu.items, options.dispatch),
  }));
  // Standard Edit roles keep copy, paste and undo working in text fields (on macOS they only work through the menu).
  if (!model.menus.some((menu) => menu.id === 'app.edit'))
    menus.splice(Math.min(1, menus.length), 0, { role: 'editMenu' });
  if (options.platform !== 'darwin') return menus;

  const appMenu: TemplateItem = {
    label: options.appName,
    submenu: [
      { role: 'about' },
      { type: 'separator' },
      {
        id: 'settings.open',
        label: options.settingsLabel ?? 'Settings…',
        accelerator: 'CmdOrCtrl+,',
        click: () => options.dispatch('settings.open', undefined),
      },
      { type: 'separator' },
      ...cliItems(options.commandLineTool),
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  };
  const hasWindowMenu = model.menus.some((menu) => menu.id === 'app.window');
  return [appMenu, ...menus, ...(hasWindowMenu ? [] : [{ role: 'windowMenu' } as TemplateItem])];
}
