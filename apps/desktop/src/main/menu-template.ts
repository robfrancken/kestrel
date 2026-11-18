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

/**
 * Zoom In's own key is ⌘+ / Ctrl++, which takes Shift on most keyboards; browsers zoom in on ⌘= too, so a hidden second
 * Zoom In takes it (hunt 5, F6).
 */
const ZOOM_IN_ALIAS: TemplateItem = { role: 'zoomIn', accelerator: 'CommandOrControl+=', visible: false };

function toItems(items: MenuModelItem[], dispatch: TemplateOptions['dispatch']): TemplateItem[] {
  return items.flatMap((item): TemplateItem[] => {
    switch (item.type) {
      case 'separator':
        return [{ type: 'separator' }];
      case 'role':
        if (!ROLES.has(item.role)) return [];
        return item.role === 'zoomIn'
          ? [{ role: 'zoomIn' }, ZOOM_IN_ALIAS]
          : [{ role: item.role as TemplateItem['role'] }];
      case 'submenu':
        return [{ label: item.label, submenu: toItems(item.items, dispatch) }];
      case 'command':
        return [
          {
            id: item.commandId,
            label: item.label,
            enabled: item.enabled,
            ...(item.accelerator ? { accelerator: item.accelerator } : {}),
            // Shown, but the key stays with the page: an editor's own key (hunt 5, F9).
            ...(item.registerAccelerator === false ? { registerAccelerator: false } : {}),
            click: () => dispatch(item.commandId, item.args),
          },
        ];
    }
  });
}

/** The model's item for a command, at any depth. */
function findCommand(
  items: MenuModelItem[],
  commandId: string,
): Extract<MenuModelItem, { type: 'command' }> | null {
  for (const item of items) {
    if (item.type === 'command' && item.commandId === commandId) return item;
    if (item.type === 'submenu') {
      const found = findCommand(item.items, commandId);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The macOS Settings item's accelerator: the user's, from the renderer's `settings.open` item (null when unbound or
 * bound to a chord Electron can't express); the default before a window sends a model with one.
 */
function settingsAccelerator(model: MenuModel): string | null {
  for (const menu of model.menus) {
    const item = findCommand(menu.items, 'settings.open');
    if (item) return item.accelerator;
  }
  return 'CmdOrCtrl+,';
}

function cliItems(tool: TemplateOptions['commandLineTool']): TemplateItem[] {
  if (!tool) return [];
  return [
    { id: 'app.cli.install', label: tool.installLabel, click: () => tool.install() },
    { id: 'app.cli.uninstall', label: tool.uninstallLabel, click: () => tool.uninstall() },
    { type: 'separator' },
  ];
}

/** A menu's items without a command, and without a separator that leaves at an end or next to another. */
function withoutCommand(items: MenuModelItem[], commandId: string): MenuModelItem[] {
  const kept = items.filter((item) => item.type !== 'command' || item.commandId !== commandId);
  return kept.filter(
    (item, i) =>
      item.type !== 'separator' || (i > 0 && i < kept.length - 1 && kept[i + 1]?.type !== 'separator'),
  );
}

export function buildMenuTemplate(model: MenuModel, options: TemplateOptions): TemplateItem[] {
  const mac = options.platform === 'darwin';
  const menus: TemplateItem[] = model.menus.map((menu) => ({
    label: menu.label,
    // macOS: Settings is in the app menu alone (hunt 5, design question 4).
    submenu: toItems(mac ? withoutCommand(menu.items, 'settings.open') : menu.items, options.dispatch),
    // macOS lists the open windows, after Bring All to Front, in the menu with this role (hunt 5, F4).
    ...(mac && menu.id === 'app.window' ? { role: 'window' as const } : {}),
  }));
  // Standard Edit roles keep copy, paste and undo working in text fields (on macOS they only work through the menu).
  if (!model.menus.some((menu) => menu.id === 'app.edit'))
    menus.splice(Math.min(1, menus.length), 0, { role: 'editMenu' });
  if (!mac) return menus;

  const accelerator = settingsAccelerator(model);
  const appMenu: TemplateItem = {
    label: options.appName,
    submenu: [
      { role: 'about' },
      { type: 'separator' },
      {
        id: 'settings.open',
        label: options.settingsLabel ?? 'Settings…',
        ...(accelerator ? { accelerator } : {}),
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
