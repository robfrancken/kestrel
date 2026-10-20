import type { MainMethods } from '@suite/contracts';
import type { BrowserWindow, MessageBoxOptions } from 'electron';

import { quoted, visible } from './dialog-text';
import { t } from './strings';

// Database 1.x amendment 2: the native dialog that approves a new or changed pre-connect command before its first run
// (`main.confirmCommand`). Only the core can ask: renderers have no route to `main.*`, so a compromised one can
// neither show nor answer it. Values are escaped and quoted (dialog-text.ts), so the box shows exactly what runs. The
// core refuses to ask for an invocation too long to review (a box doesn't scroll). Cancel is the default; only Run
// approves. ROB-121's "Run a program?" box (confirm-program.ts) is shown the same way (`confirmInBox`).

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

/** Where main's confirmation boxes go, and how they are shown. */
export interface ConfirmerDeps {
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

/** What runs: the program, each argument on its own line, the folder and the user's variables, values quoted. */
function detail(params: ConfirmParams): string {
  const args = params.args.map(quoted);
  const variables = Object.entries(params.env).map(([name, value]) => `${visible(name)}=${quoted(value)}`);
  const sections = [
    [t('preConnect.detail')],
    [t('preConnect.program'), quoted(params.program)],
    ...(args.length > 0 ? [[t('preConnect.arguments'), ...args]] : []),
    [t('preConnect.folder'), quoted(params.cwd)],
    ...(variables.length > 0 ? [[t('preConnect.variables'), ...variables]] : []),
  ];
  return sections.map((lines) => lines.join('\n')).join('\n\n');
}

/**
 * The box's window: the asking one, else the focused one, else any. On macOS a box with no parent runs modally: it
 * blocks the main process and ignores the signal. So it's app-modal only when no window is open.
 */
function parentWindow(deps: ConfirmerDeps, windowId: string | null): BrowserWindow | null {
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

/** What a confirmation box says; its buttons are Run and Cancel, in that order. */
export interface ConfirmBox {
  title: string;
  message: string;
  detail: string;
  buttons: [run: string, cancel: string];
}

/**
 * Shows `box` as a warning on its window (see `parentWindow`), Cancel the default and the Esc answer, and answers
 * confirmed only when the user chose Run; not confirmed, without showing anything, when already cancelled.
 */
export async function confirmInBox(
  deps: ConfirmerDeps,
  windowId: string | null,
  box: ConfirmBox,
  signal: AbortSignal,
): Promise<{ confirmed: boolean }> {
  if (signal.aborted) return { confirmed: false };
  const parent = parentWindow(deps, windowId);
  if (parent) reveal(parent);
  const { response } = await deps.box.show(parent, {
    type: 'warning',
    ...box,
    defaultId: CANCEL,
    cancelId: CANCEL,
    noLink: true,
    // Closes the box as if cancelled when the core cancels the question or goes away.
    signal,
  });
  return { confirmed: response === RUN && !signal.aborted };
}

/** Shows the pre-connect command's box (see `confirmInBox`). */
export function createCommandConfirmer(deps: ConfirmerDeps): CommandConfirmer {
  return (params, signal) => {
    const names = { connection: visible(params.connectionName), destination: visible(params.destination) };
    const box: ConfirmBox = {
      title: t('preConnect.title', names),
      message: t('preConnect.message', names),
      detail: detail(params),
      buttons: [t('preConnect.run'), t('preConnect.cancel')],
    };
    return confirmInBox(deps, params.windowId, box, signal);
  };
}
