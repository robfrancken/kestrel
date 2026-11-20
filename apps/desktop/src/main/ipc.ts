import { app, ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';

import { IPC } from '../shared/handshake';
import * as check from '../shared/validate';

// The main-process side of the preload API (spec 02 §10). Every handler checks that the sender is one of the app's
// windows and validates its arguments again: a compromised page could send IPC of its own.

export interface IpcDeps {
  windowFor(contents: Electron.WebContents): { id: string; window: BrowserWindow } | null;
  newWindow(options: { connectionId?: string }): void;
  /** The theme's background, validated as '#rrggbb' (theming design §10). */
  setBackground(color: string): void;
  isTestBuild: boolean;
  crashCore(): void;
  /** The page called `window.close()`: its answer to the close guard (close-guard.ts), never a close by itself. */
  closeAnswered(windowId: string): void;
  /** The page listens for commands, so the close guard asks it before the window closes. */
  commandsReady(windowId: string): void;
}

type Sender = { id: string; window: BrowserWindow };

/** Registers a one-way channel. Bad senders and bad arguments are dropped. */
export function onMessage(
  deps: Pick<IpcDeps, 'windowFor'>,
  channel: string,
  handler: (sender: Sender, ...args: unknown[]) => void,
): void {
  ipcMain.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
    const sender = deps.windowFor(event.sender);
    if (!sender) return;
    try {
      handler(sender, ...args);
    } catch {
      // Invalid arguments: the preload already rejected them for an honest page.
    }
  });
}

/** Registers an invoke channel. Bad senders and bad arguments reject. */
export function onInvoke(
  deps: Pick<IpcDeps, 'windowFor'>,
  channel: string,
  handler: (sender: Sender, ...args: unknown[]) => unknown,
): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    const sender = deps.windowFor(event.sender);
    if (!sender) throw new Error('Unknown sender');
    return handler(sender, ...args);
  });
}

export function registerWindowIpc(deps: IpcDeps): void {
  onMessage(deps, IPC.setTitle, ({ window }, title) => window.setTitle(check.text(title, 'title')));
  // Best effort (WP 1.8 item 10): Electron has no API that tints a native frame, so this only validates. The
  // in-page accent strip is the reliable cue.
  onMessage(deps, IPC.setAccent, (_sender, color) => void check.accent(color));
  // Theming design §10: every window takes the theme's background, and windows.json keeps it for new windows.
  onMessage(deps, IPC.setBackground, (_sender, color) => deps.setBackground(check.background(color)));
  onMessage(deps, IPC.newWindow, (_sender, options) => deps.newWindow(check.newWindowOptions(options)));
  onMessage(deps, IPC.closeWindow, ({ id }) => deps.closeAnswered(id));
  onMessage(deps, IPC.commandsReady, ({ id }) => deps.commandsReady(id));

  if (deps.isTestBuild) {
    onInvoke(deps, IPC.testCrashCore, () => deps.crashCore());
    onInvoke(deps, IPC.testMetrics, () => app.getAppMetrics());
  }
}
