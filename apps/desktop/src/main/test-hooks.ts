import type { OpenRequest } from '@suite/contracts';
import type { BrowserWindow, BrowserWindowConstructorOptions, WebContents } from 'electron';

import type { AppIcon } from './app-icon';

// Main-process hooks for the E2E tests (WP 1.8 item 5): installed as `globalThis.suiteMainTest` only when
// SUITE_TEST=1, and reached from Playwright with `app.evaluate`. Never present in a normal run. Also how a test build
// shows and focuses its windows (SUITE_TEST_WINDOWS, below).

export interface MainTestHooks {
  windowIds(): string[];
  /** Opens a window as `window.newWindow` would; returns its id. */
  newWindow(options: { connectionId?: string }): string;
  closeWindow(windowId: string): void;
  windowUrl(windowId: string): string;
  /** Window ids whose workspace the main process asked the core to delete, in order. */
  deletedWorkspaces(): string[];
  /** Kills the core as a crash would. */
  crashCore(): void;
  coreState(): string;
  corePid(): number;
  /** `drivers.list` over a main-process port: proves the current core answers. */
  coreDriverCount(): Promise<number>;
  /** What the app copied to the clipboard; test builds never write the real one. */
  clipboardText(): string;
  /** A command's item in the menu that window's clicks come from (the application menu on macOS). */
  menuItem(
    commandId: string,
    windowId: string,
  ): { label: string; accelerator: string | null; enabled: boolean } | null;
  clickMenuItem(commandId: string, windowId: string): void;
  focusWindow(windowId: string): void;
  menuBarAutoHide(windowId: string): boolean;
  /** Open requests waiting for that window's page to subscribe. */
  pendingOpenRequests(windowId: string): OpenRequest[];
  /** Every open request delivered, in order. */
  openRequestDeliveries(): { windowId: string; request: OpenRequest }[];
  /** The security-relevant webPreferences a window was created with. */
  webPreferences(windowId: string): Record<string, boolean | undefined>;
  /** The app icon the main process sets (app-icon.ts), and whether Electron can load it. */
  appIcon(): AppIcon & { loads: boolean };
  /** `app.enableSandbox()` took effect. */
  sandboxEnabled(): boolean;
  /** Has the core encrypt, decrypt and read the status through `main.secrets.*`. */
  secretsRoundTrip(plaintext: string): Promise<{
    ciphertext: string;
    plaintext: string;
    status: { available: boolean; backend: string; weak: boolean };
  }>;
  /** Every process's type, pid and working set in KB (`app.getAppMetrics()`), for PERF-2 and PERF-6 (04 §6). */
  appMetrics(): { type: string; pid: number; workingSetKb: number }[];
  /**
   * The core's per-statement timestamps (wall-clock ms): when query.resultOpened went out and when the first rows
   * came from the driver, most recent last. For PERF-3 (04 §6).
   */
  queryTimings(): Promise<
    { runId: string; statementIndex: number; resultOpenedAt: number; firstRowsAt: number | null }[]
  >;
}

export function isTestBuild(env: Record<string, string | undefined> = process.env): boolean {
  return env['SUITE_TEST'] === '1';
}

export function installTestHooks(hooks: MainTestHooks): void {
  (globalThis as { suiteMainTest?: MainTestHooks }).suiteMainTest = hooks;
}

/**
 * How a test build presents its windows (SUITE_TEST_WINDOWS), so an E2E run doesn't take over the screen: `hidden`
 * never shows or focuses them, `inactive` shows them without focus, `shown` behaves as a normal run.
 */
export const WINDOW_MODES = ['hidden', 'inactive', 'shown'] as const;
export type WindowMode = (typeof WINDOW_MODES)[number];

/** A normal run is always `shown`; a test build is `hidden` unless SUITE_TEST_WINDOWS names another mode. */
export function readWindowMode(env: Record<string, string | undefined> = process.env): WindowMode {
  if (!isTestBuild(env)) return 'shown';
  return WINDOW_MODES.find((mode) => mode === env['SUITE_TEST_WINDOWS']) ?? 'hidden';
}

/**
 * A window's options in that mode. Outside `shown` it starts hidden and keeps painting at full speed while nobody
 * sees it, so screenshots, videos and the page's timers work as on screen.
 */
export function windowModeOptions(
  mode: WindowMode,
  options: BrowserWindowConstructorOptions,
): BrowserWindowConstructorOptions {
  if (mode === 'shown') return options;
  return {
    ...options,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: { ...options.webPreferences, backgroundThrottling: false },
  };
}

/**
 * Shows a window created hidden, maximized or full screen as it was saved: without focus when `inactive`, and not
 * at all when `hidden` (maximizing or going full screen would show it too).
 */
export function showWindow(
  window: Pick<BrowserWindow, 'show' | 'showInactive' | 'maximize' | 'setFullScreen'>,
  mode: WindowMode,
  saved: { maximized: boolean; fullScreen: boolean } = { maximized: false, fullScreen: false },
): void {
  if (mode === 'hidden') return;
  if (saved.maximized) window.maximize();
  if (saved.fullScreen) window.setFullScreen(true);
  if (mode === 'shown') window.show();
  else window.showInactive();
}

/** Brings a window to the front with focus (a notification's click, a second instance), as far as the mode allows. */
export function raiseWindow(
  window: Pick<BrowserWindow, 'show' | 'showInactive' | 'focus' | 'isMinimized' | 'restore'>,
  mode: WindowMode,
): void {
  if (mode === 'hidden') return;
  if (mode === 'inactive') {
    window.showInactive();
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

/**
 * Focuses a window for a test. Outside `shown` only its page takes focus: focusing the window would show it and
 * make the app the active one.
 */
export function focusTestWindow(
  window: Pick<BrowserWindow, 'focus'> & { webContents: Pick<WebContents, 'focus'> },
  mode: WindowMode,
): void {
  if (mode === 'shown') window.focus();
  else window.webContents.focus();
}
