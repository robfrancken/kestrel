import type { MenuModel } from '@suite/contracts';
import { Menu, type BrowserWindow } from 'electron';

import { IPC } from '../shared/handshake';
import { buildMenuTemplate } from './menu-template';
import { t } from './strings';

// Native menus (WP 1.8 item 6, spec 03 §7.3). macOS has one application menu: it shows the focused window's model
// and its clicks go to that window. Windows and Linux give each window its own menu bar (auto-hidden, Alt shows it).

export interface MenuController {
  /** A window sent its model (`menu.setModel`). */
  setModel(windowId: string, window: BrowserWindow, model: MenuModel): void;
  /** Call when a window is created, focused and closed. */
  windowCreated(windowId: string, window: BrowserWindow): void;
  windowFocused(windowId: string, window: BrowserWindow): void;
  windowClosed(windowId: string): void;
  /** The menu a window's clicks come from: the application menu on macOS, the window's own elsewhere. */
  menuFor(windowId: string): Menu | null;
}

const EMPTY: MenuModel = { menus: [] };

export function createMenuController(options: {
  platform: NodeJS.Platform;
  appName: string;
}): MenuController {
  const models = new Map<string, MenuModel>();
  const windowMenus = new Map<string, Menu>();
  let appMenuOwner: string | null = null;

  const build = (window: BrowserWindow, model: MenuModel): Menu =>
    Menu.buildFromTemplate(
      buildMenuTemplate(model, {
        platform: options.platform,
        appName: options.appName,
        settingsLabel: t('menu.settings'),
        dispatch: (commandId, args) => {
          if (!window.isDestroyed()) window.webContents.send(IPC.menuCommand, commandId, args);
        },
      }),
    );

  function apply(windowId: string, window: BrowserWindow): void {
    const menu = build(window, models.get(windowId) ?? EMPTY);
    if (options.platform === 'darwin') {
      appMenuOwner = windowId;
      Menu.setApplicationMenu(menu);
    } else {
      windowMenus.set(windowId, menu);
      window.setMenu(menu);
    }
  }

  if (options.platform === 'darwin') {
    // Before any window sends a model: the app menu alone (About, Settings, Quit) and the Edit roles.
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        buildMenuTemplate(EMPTY, { platform: 'darwin', appName: options.appName, dispatch: () => undefined }),
      ),
    );
  }

  return {
    setModel(windowId, window, model) {
      models.set(windowId, model);
      const isActive =
        options.platform !== 'darwin' ||
        appMenuOwner === null ||
        appMenuOwner === windowId ||
        window.isFocused();
      if (isActive) apply(windowId, window);
    },
    windowCreated(windowId, window) {
      if (options.platform !== 'darwin') apply(windowId, window);
    },
    windowFocused(windowId, window) {
      if (options.platform === 'darwin' && appMenuOwner !== windowId) apply(windowId, window);
    },
    windowClosed(windowId) {
      models.delete(windowId);
      windowMenus.delete(windowId);
      if (appMenuOwner === windowId) appMenuOwner = null;
    },
    menuFor(windowId) {
      return options.platform === 'darwin' ? Menu.getApplicationMenu() : (windowMenus.get(windowId) ?? null);
    },
  };
}
