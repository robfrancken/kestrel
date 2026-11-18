import { BrowserWindow, screen, type WebContents } from 'electron';
import { v7 as uuidv7 } from 'uuid';

import type { CloseReason } from './close-guard';
import { showWindow, windowModeOptions, type WindowMode } from './test-hooks';
import {
  closeEndsSession,
  fitToDisplays,
  newWindowBounds,
  readWindowBackground,
  readWindowState,
  windowBackgroundOptions,
  windowFrameOptions,
  writeWindowState,
  type SavedWindow,
} from './window-state';

// Window management (WP 1.8 item 1): creation, ids, state in windows.json, and restore.

export interface CreateWindowOptions {
  /** Restores a saved window; a new window gets a fresh UUIDv7. */
  windowId?: string;
  /** Passed to the new renderer as the `connectionId` query parameter. */
  connectionId?: string;
}

export interface WindowManagerOptions {
  stateFile: string;
  preloadPath: string;
  /** Off in packaged builds unless SUITE_DEBUG=1 (security-policy.ts). */
  devTools: boolean;
  /** Every window's icon, where the platform takes it from the window (app-icon.ts). */
  icon?: string;
  /** How windows show: `shown` except in test builds (test-hooks.ts). */
  mode: WindowMode;
  /** Extra webPreferences arguments, read by the preload from `process.argv`. */
  preloadArguments(windowId: string): string[];
  /** Loads the renderer with the given query parameters. */
  load(window: BrowserWindow, query: Record<string, string>): Promise<void>;
  /** Called once per window before it loads: security hardening, menus, crash handling. */
  onCreated(window: BrowserWindow, windowId: string): void;
  /**
   * A window is about to close: true lets it, false holds it while its page is asked about unsaved work (close-guard.ts).
   * `quit` when the close ends the session, which keeps the window's tabs.
   */
  mayClose(windowId: string, reason: CloseReason): boolean;
  /** A window was closed by the user (not by quitting): its workspace goes. */
  onClosedByUser(windowId: string): void;
}

export interface WindowManager {
  createWindow(options?: CreateWindowOptions): BrowserWindow;
  /** Reopens the windows saved in windows.json, or one new window when there are none. */
  restoreWindows(): void;
  windowFor(contents: WebContents): { id: string; window: BrowserWindow } | null;
  byId(windowId: string): BrowserWindow | null;
  ids(): string[];
  /** The webPreferences a window was created with. */
  webPreferences(windowId: string): Electron.WebPreferences | null;
  /** From now on closing windows keeps their state and workspaces (app quit). Saves the state once more. */
  beginQuit(): void;
  /** Writes windows.json now. */
  save(): void;
  /** The theme's background ('#rrggbb'): applied to every window and kept for the windows of the next start. */
  setBackground(color: string): void;
}

const SAVE_DELAY_MS = 500;

export function createWindowManager(options: WindowManagerOptions): WindowManager {
  const windows = new Map<string, BrowserWindow>();
  const preferences = new Map<string, Electron.WebPreferences>();
  let quitting = false;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  // Theming design §10: new windows open in the last theme's background, so a dark theme doesn't flash white.
  let background = readWindowBackground(options.stateFile);

  const snapshot = (id: string, window: BrowserWindow): SavedWindow => ({
    id,
    bounds: window.getNormalBounds(),
    maximized: window.isMaximized(),
    fullScreen: window.isFullScreen(),
  });

  function save(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    const saved = [...windows].filter(([, w]) => !w.isDestroyed()).map(([id, w]) => snapshot(id, w));
    try {
      writeWindowState(options.stateFile, saved, background);
    } catch {
      // A read-only or full disk loses window positions, nothing else.
    }
  }

  const scheduleSave = (): void => {
    if (quitting) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(save, SAVE_DELAY_MS);
  };

  function beginQuit(): void {
    if (quitting) return;
    save();
    quitting = true;
  }

  /** The window a new one opens down and right of: the focused one, else the last opened (hunt 5, F5). */
  function opener(): BrowserWindow | null {
    const open = [...windows.values()].filter((window) => !window.isDestroyed());
    return open.find((window) => window.isFocused()) ?? open.at(-1) ?? null;
  }

  function createWindow(create: CreateWindowOptions = {}, saved?: SavedWindow): BrowserWindow {
    const windowId = create.windowId ?? uuidv7();
    const display = screen.getPrimaryDisplay();
    const bounds = saved
      ? fitToDisplays(saved.bounds, screen.getAllDisplays(), display)
      : newWindowBounds(opener()?.getNormalBounds() ?? null, screen.getAllDisplays(), display);
    // Spec 01 §7: sandboxed, isolated, no Node, web security on; spellcheck off.
    const webPreferences = {
      preload: options.preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      // On Windows and Linux Chromium downloads Hunspell dictionaries from a Google CDN (suite principles §3.1); the
      // app has no prose to check.
      spellcheck: false,
      devTools: options.devTools,
      additionalArguments: options.preloadArguments(windowId),
    };
    const windowOptions = windowModeOptions(options.mode, {
      ...bounds,
      ...windowFrameOptions(process.platform),
      ...windowBackgroundOptions(background),
      ...(options.icon ? { icon: options.icon } : {}),
      show: false,
      webPreferences,
    });
    const window = new BrowserWindow(windowOptions);
    windows.set(windowId, window);
    preferences.set(windowId, windowOptions.webPreferences ?? webPreferences);
    options.onCreated(window, windowId);

    window.once('ready-to-show', () => showWindow(window, options.mode, saved));
    for (const event of [
      'resize',
      'move',
      'maximize',
      'unmaximize',
      'enter-full-screen',
      'leave-full-screen',
    ])
      window.on(event as 'resize', scheduleSave);
    // The last window on Windows and Linux takes the app with it: keep it, and its workspace, for restore.
    window.on('close', (event) => {
      const open = [...windows.values()].filter((w) => !w.isDestroyed()).length;
      const endsSession = closeEndsSession({ platform: process.platform, openWindows: open });
      if (!quitting && !options.mayClose(windowId, endsSession ? 'quit' : 'window')) {
        event.preventDefault();
        return;
      }
      if (endsSession) beginQuit();
    });
    window.on('closed', () => {
      if (quitting) return;
      windows.delete(windowId);
      preferences.delete(windowId);
      save();
      options.onClosedByUser(windowId);
    });

    const query: Record<string, string> = {};
    if (create.connectionId) query['connectionId'] = create.connectionId;
    void options.load(window, query);
    if (!saved) scheduleSave();
    return window;
  }

  return {
    createWindow: (create) => createWindow(create),
    restoreWindows() {
      const saved = readWindowState(options.stateFile);
      if (saved.length === 0) {
        createWindow();
        return;
      }
      for (const entry of saved) createWindow({ windowId: entry.id }, entry);
    },
    windowFor(contents) {
      for (const [id, window] of windows)
        if (!window.isDestroyed() && window.webContents === contents) return { id, window };
      return null;
    },
    byId: (windowId) => {
      const window = windows.get(windowId);
      return window && !window.isDestroyed() ? window : null;
    },
    ids: () => [...windows.keys()],
    webPreferences: (windowId) => preferences.get(windowId) ?? null,
    beginQuit,
    save,
    setBackground(color) {
      if (color === background) return;
      background = color;
      for (const window of windows.values()) if (!window.isDestroyed()) window.setBackgroundColor(color);
      scheduleSave();
    },
  };
}
