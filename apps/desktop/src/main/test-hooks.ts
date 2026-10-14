import type { OpenRequest } from '@suite/contracts';

import type { AppIcon } from './app-icon';

// Main-process hooks for the E2E tests (WP 1.8 item 5): installed as `globalThis.suiteMainTest` only when
// SUITE_TEST=1, and reached from Playwright with `app.evaluate`. Never present in a normal run.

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
