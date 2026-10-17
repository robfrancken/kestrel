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
  box: MessageBoxLike;
}

const RUN = 0;
const CANCEL = 1;

/** Control and format characters (bidi overrides and isolates, zero-width ones, BOM), lone surrogates, U+2028/9. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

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

/** Shows the box on the asking window (app-modal when it's gone); answers not confirmed if already cancelled. */
export function createCommandConfirmer(deps: CommandConfirmerDeps): CommandConfirmer {
  return async (params, signal) => {
    if (signal.aborted) return { confirmed: false };
    const parent = params.windowId === null ? null : deps.windowById(params.windowId);
    const { response } = await deps.box.show(parent, boxOptions(params, signal));
    return { confirmed: response === RUN && !signal.aborted };
  };
}
