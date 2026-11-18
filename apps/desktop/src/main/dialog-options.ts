import path from 'node:path';

import type { OpenDialogOptions } from 'electron';

import type { FileGrantAccess } from '../shared/handshake';
import type { OpenDirectoryOptions, OpenFileOptions } from '../shared/validate';
import { isSqlFile } from './file-grants';
import { t } from './strings';

// Pure helpers for dialogs.ts (WP 1.8 item 7): request → Electron options, Electron result → path or null.

/**
 * A local site's address (local sites design §11.1 and its coordinator approval): `127.0.0.1`, `[::1]` or `localhost`.
 * URL has already lowercased the host and turned `127.1` or `0x7f.0.0.1` into `127.0.0.1`.
 */
const LOOPBACK_HOST = /^(?:127\.0\.0\.1|\[::1\]|localhost)$/;

/**
 * A name the sites router serves (local sites §7.2; Phase 3 plan §3.2.6): one or more labels under `localhost`, or under
 * `test` once `.test` names are on. Nothing after the TLD: `shop.test.evil.com` and `shop.test.` aren't router names.
 */
const ROUTER_HOST = /^(?:[a-z0-9-]{1,63}\.)+(?:localhost|test)$/;

/** The router's ports: none (80, once ports 80 and 443 are on) or an unprivileged one. URL drops `:80` for http. */
const isRouterPort = (port: string): boolean =>
  port === '' || (Number(port) >= 1024 && Number(port) <= 65_535);

/**
 * `shell.openExternal` only opens web pages and mail: never files, other apps or scripts (spec 01 §7). Plain `http:`
 * only reaches a site running on this machine, never with credentials: a loopback address with an explicit port
 * (`http://localhost:80` has none, and is refused), or a router name on one of the router's ports.
 */
export function isAllowedExternalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol === 'http:') {
      if (url.username !== '' || url.password !== '') return false;
      if (LOOPBACK_HOST.test(url.hostname)) return url.port !== '';
      return ROUTER_HOST.test(url.hostname) && isRouterPort(url.port);
    }
    return url.protocol === 'https:' || url.protocol === 'mailto:';
  } catch {
    return false;
  }
}

/**
 * A dialog request's `grant` (shared/validate.ts): `true` grants its results as the dialog's kind (`GRANT_OF`), a purpose
 * grants them for that purpose (ROB-121), and `false` or none grants nothing.
 */
export type DialogGrant = boolean | FileGrantAccess;

/** Whether a dialog's result is granted to the core: `grant: true` (read, write, folder) or a purpose. */
const isGranting = (request: { grant?: DialogGrant }): boolean =>
  request.grant === true || typeof request.grant === 'string';

/**
 * ROB-121: main words the dialogs whose pick lasts (`key`, `database`, `project`, `sync`) itself, so the page can't dress up
 * what the user is agreeing to. Electron shows `message` on macOS and `title` elsewhere, so both are set. The page's
 * title stands for every other dialog.
 */
export function purposeText(
  request: { grant?: DialogGrant; title?: string },
  kind: 'open' | 'save' | 'directory',
): { title?: string; message?: string } {
  let text: string | undefined;
  if (request.grant === 'key') text = t('dialog.key');
  else if (request.grant === 'database') text = t(kind === 'save' ? 'dialog.databaseNew' : 'dialog.database');
  else if (request.grant === 'project') text = t('dialog.project');
  else if (request.grant === 'sync') text = t('dialog.sync');
  else if (request.grant === 'plugin') text = t('dialog.plugin');
  if (text !== undefined) return { title: text, message: text };
  return request.title === undefined ? {} : { title: request.title };
}

export function openDialogOptions(
  request: OpenFileOptions | OpenDirectoryOptions,
  kind: 'file' | 'directory',
  showHidden = false,
): OpenDialogOptions {
  const options: OpenDialogOptions = purposeText(request, kind === 'file' ? 'open' : 'directory');
  if ('defaultPath' in request && request.defaultPath !== undefined)
    options.defaultPath = request.defaultPath;
  if ('filters' in request && request.filters) options.filters = request.filters;
  options.properties =
    kind === 'directory'
      ? ['openDirectory', 'createDirectory']
      : ['openFile', ...('multiple' in request && request.multiple ? (['multiSelections'] as const) : [])];
  if (showHidden) options.properties.push('showHiddenFiles');
  return options;
}

/**
 * ROB-89: the paths of a dialog result that become SQL file grants: only from a dialog with a filter for .sql alone,
 * and only .sql files. The request's filters decide, so every such dialog grants: the query tabs' open and save, Run
 * SQL file and the SQL-format export. Pickers with any other filters (SSH keys, TLS keys, tool paths, pre-connect
 * commands, other imports and exports, .sql among other extensions) grant nothing. The core checks the real path again.
 */
export function sqlFileGrants(
  request: { filters?: readonly { extensions: readonly string[] }[] },
  paths: readonly string[],
): string[] {
  const sqlDialog =
    request.filters?.some(
      (filter) => filter.extensions.length === 1 && filter.extensions[0]?.toLowerCase() === 'sql',
    ) ?? false;
  return sqlDialog ? paths.filter(isSqlFile) : [];
}

/** The kind of grant each dialog's results become when its request has `grant`. */
const GRANT_OF = { open: 'read', save: 'write', directory: 'folder' } as const;

/**
 * ROB-89, ROB-99: the grants a dialog's result becomes, for main to send the core before the page gets the paths. The
 * SQL file grants as sqlFileGrants decides, and, only when the request has `grant` (the transfer and import/export
 * dialogs), every path for the core to read (open), write (save) or export into (directory), or, with a purpose
 * (ROB-121), for that purpose. Tool and command pickers don't ask, so they grant nothing. The core checks the real path again.
 */
export function dialogGrants(
  request: { filters?: readonly { extensions: readonly string[] }[]; grant?: DialogGrant },
  kind: keyof typeof GRANT_OF,
  paths: readonly string[],
): { access: FileGrantAccess; paths: string[] }[] {
  const grants: { access: FileGrantAccess; paths: string[] }[] = [];
  const sql = kind === 'directory' ? [] : sqlFileGrants(request, paths);
  if (sql.length > 0) grants.push({ access: 'sql', paths: sql });
  // `true` keeps its ROB-99 meaning; a purpose grants itself (ROB-121). `validate` refused any purpose the dialog
  // doesn't offer.
  if (isGranting(request) && paths.length > 0)
    grants.push({
      access: request.grant === true ? GRANT_OF[kind] : (request.grant as FileGrantAccess),
      paths: [...paths],
    });
  return grants;
}

/** The longest file name the dialogs are given; most file systems allow 255. */
const FILE_NAME_MAX = 255;

/**
 * Names Windows keeps for devices, also with an extension (`NUL.csv`); the core's export file names avoid them too.
 * Includes COM0, LPT0, the superscript digits (COM¹ to COM³) and the console handles CONIN$ and CONOUT$.
 */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\s*\..*)?$/i;

/** Cuts to FILE_NAME_MAX UTF-16 code units, never half a surrogate pair, and drops trailing dots and spaces. */
function cutName(name: string): string {
  const cut = name.slice(0, FILE_NAME_MAX);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).replace(/[.\s]+$/, '');
}

/**
 * A file name from a renderer's `defaultPath`: its last segment by either separator, with no format characters (bidi
 * controls can disguise an extension: `report<RLO>vsc.exe` shows as `reportexe.csv`), no characters Windows refuses or
 * control characters, no leading dots (no hidden dotfile) or trailing dots and spaces, at most FILE_NAME_MAX UTF-16
 * code units, never half a surrogate pair, and a Windows device name prefixed with `_`. The device check comes after
 * the cut (a long run of spaces can cut `CON   …x` down to `CON`), and the prefix is cut again to fit. Null when
 * nothing is left.
 */
export function cleanFileName(value: string | undefined): string | null {
  const name = (value?.split(/[\\/]/).pop() ?? '').replace(/\p{Cf}/gu, '').replace(/[<>:"|?*\p{Cc}]/gu, '_');
  const cut = cutName(name.replace(/^[.\s]+/, ''));
  const clean = WINDOWS_DEVICE.test(cut) ? cutName(`_${cut}`) : cut;
  return clean === '' ? null : clean;
}

/**
 * Where a dialog opens (review of #102). A dialog that grants never takes a folder from the renderer, which could aim it
 * at ~/Library/LaunchAgents or preselect ~/.ssh/id_ed25519 for one Enter press: a save dialog keeps a clean file name
 * from `defaultPath`, and every granting dialog opens in the folder the last one returned (`lastFolder`), or where the
 * system chooses. Dialogs that grant nothing (the SQL file dialogs: a tab's folder) open where they ask.
 */
export function dialogDefaultPath(
  request: { defaultPath?: string; grant?: DialogGrant },
  kind: keyof typeof GRANT_OF,
  lastFolder: string | null,
  keyFolder: string | null = null,
): string | undefined {
  if (!isGranting(request)) return request.defaultPath;
  // ROB-121: a key dialog opens in ~/.ssh where there is one, which is main's choice.
  if (request.grant === 'key' && keyFolder !== null) return keyFolder;
  const name = kind === 'save' ? cleanFileName(request.defaultPath) : null;
  if (name === null) return lastFolder ?? undefined;
  return lastFolder === null ? name : path.join(lastFolder, name);
}

/**
 * Where granting dialogs open until one returned a folder (review of #106): one main picks, the user's Documents, or
 * home where that is missing. Never where the system remembers, which a dialog the page aimed may have set.
 */
export function grantStartFolder(
  documents: () => string,
  home: string,
  exists: (folder: string) => boolean,
): string {
  try {
    const folder = documents();
    if (folder !== '' && exists(folder)) return folder;
  } catch {
    // No Documents folder on this system.
  }
  return home;
}

/** `~/.ssh` for a key dialog to open in, or null where the user has none. */
export function keyStartFolder(home: string, exists: (folder: string) => boolean): string | null {
  const folder = path.join(home, '.ssh');
  return exists(folder) ? folder : null;
}

/** The folder a granting dialog's result leaves for the next one: the folder chosen, or the chosen file's. */
export function lastGrantedFolder(
  request: { grant?: DialogGrant },
  kind: keyof typeof GRANT_OF,
  paths: readonly string[],
  previous: string | null,
): string | null {
  const [first] = paths;
  // A key pick doesn't move it: the next CSV import must not open in ~/.ssh.
  if (!isGranting(request) || request.grant === 'key' || first === undefined) return previous;
  return kind === 'directory' ? first : path.dirname(first);
}

export function openResult(result: { canceled: boolean; filePaths: string[] }): string[] | null {
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths;
}

export function saveResult(result: { canceled: boolean; filePath?: string }): string | null {
  return result.canceled || !result.filePath ? null : result.filePath;
}
