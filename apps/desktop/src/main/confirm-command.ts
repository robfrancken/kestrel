import type { MainMethods } from '@suite/contracts';
import type { BrowserWindow, MessageBoxOptions } from 'electron';

import { t } from './strings';

// Database 1.x amendment 2: the native dialog that approves a new or changed pre-connect command before its first run
// (`main.confirmCommand`). Only the core can ask: renderers have no route to `main.*`, so a compromised one can
// neither show nor answer it. Electron's message boxes are plain text; characters that could hide or reorder what is
// shown are written escaped, so the box shows exactly what runs. Cancel is the default; only Run approves.

type ConfirmParams = MainMethods['main.confirmCommand']['params'];

/** The `main.confirmCommand` handler: `{ confirmed: true }` only when the user chose Run. */
export type CommandConfirmer = (
  params: ConfirmParams,
  signal: AbortSignal,
) => Promise<{ confirmed: boolean }>;

/** `dialog.showMessageBox`, on `parent` or app-modal. Behind an interface so it unit-tests without Electron. */
export interface MessageBoxLike {
  show(parent: BrowserWindow | null, options: MessageBoxOptions): Promise<{ response: number }>;
}

export interface CommandConfirmerDeps {
  /** The asking window, or null when it's gone. */
  windowById(id: string): BrowserWindow | null;
  /** The focused app window, when the asking one is unknown. */
  focusedWindow(): BrowserWindow | null;
  /** Any open app window, when none is focused. */
  anyWindow(): BrowserWindow | null;
  box: MessageBoxLike;
}

const RUN = 0;
const CANCEL = 1;

/**
 * Characters that could hide or reorder what is shown: control and format ones (bidi overrides and isolates, zero-width
 * ones, BOM), lone surrogates, line and paragraph separators, default-ignorable ones (variation selectors, Hangul
 * fillers…), and every space separator but the plain space.
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?! )\p{Zs}/gu;

/** `text` with every hidden character written as `\u{XXXX}`. */
const visible = (text: string): string =>
  text.replace(
    HIDDEN,
    (char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}}`,
  );

/** What runs: the program, each argument on its own line, the folder and the user's variables. */
function detail(params: ConfirmParams): string {
  const args = params.args.map((arg) => (arg === '' ? t('preConnect.empty') : visible(arg)));
  const variables = Object.entries(params.env).map(([name, value]) => `${visible(name)}=${visible(value)}`);
  const sections = [
    [t('preConnect.detail')],
    [t('preConnect.program'), visible(params.program)],
    ...(args.length > 0 ? [[t('preConnect.arguments'), ...args]] : []),
    [t('preConnect.folder'), visible(params.cwd)],
    ...(variables.length > 0 ? [[t('preConnect.variables'), ...variables]] : []),
  ];
  return sections.map((lines) => lines.join('\n')).join('\n\n');
}

function boxOptions(params: ConfirmParams, signal: AbortSignal): MessageBoxOptions {
  const names = { connection: visible(params.connectionName), destination: visible(params.destination) };
  return {
    type: 'warning',
    title: t('preConnect.title', names),
    message: t('preConnect.message', names),
    detail: detail(params),
    buttons: [t('preConnect.run'), t('preConnect.cancel')],
    defaultId: CANCEL,
    cancelId: CANCEL,
    noLink: true,
    // Closes the box as if cancelled when the core cancels the open or goes away.
    signal,
  };
}

/**
 * The box's window: the asking one, else the focused one, else any. On macOS a box with no parent runs modally: it
 * blocks the main process and ignores the signal. So it's app-modal only when no window is open.
 */
function parentWindow(deps: CommandConfirmerDeps, windowId: string | null): BrowserWindow | null {
  return (windowId === null ? null : deps.windowById(windowId)) ?? deps.focusedWindow() ?? deps.anyWindow();
}

/** A box on a minimized or hidden window can't be seen: bring the window back first. */
function reveal(window: BrowserWindow): void {
  const minimized = window.isMinimized();
  const hidden = !window.isVisible();
  if (minimized) window.restore();
  if (hidden) window.show();
  if (minimized || hidden) window.focus();
}

/** Shows the box (see `parentWindow`); answers not confirmed if already cancelled. */
export function createCommandConfirmer(deps: CommandConfirmerDeps): CommandConfirmer {
  return async (params, signal) => {
    if (signal.aborted) return { confirmed: false };
    const parent = parentWindow(deps, params.windowId);
    if (parent) reveal(parent);
    const { response } = await deps.box.show(parent, boxOptions(params, signal));
    return { confirmed: response === RUN && !signal.aborted };
  };
}
