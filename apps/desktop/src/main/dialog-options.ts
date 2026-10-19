import path from 'node:path';

import type { OpenDialogOptions } from 'electron';

import type { FileGrantAccess } from '../shared/handshake';
import type { OpenDirectoryOptions, OpenFileOptions } from '../shared/validate';
import { isSqlFile } from './file-grants';

// Pure helpers for dialogs.ts (WP 1.8 item 7): request → Electron options, Electron result → path or null.

/** `shell.openExternal` only opens web pages and mail: never files, other apps or scripts (spec 01 §7). */
export function isAllowedExternalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'mailto:';
  } catch {
    return false;
  }
}

export function openDialogOptions(
  request: OpenFileOptions | OpenDirectoryOptions,
  kind: 'file' | 'directory',
): OpenDialogOptions {
  const options: OpenDialogOptions = {};
  if (request.title !== undefined) options.title = request.title;
  if ('defaultPath' in request && request.defaultPath !== undefined)
    options.defaultPath = request.defaultPath;
  if ('filters' in request && request.filters) options.filters = request.filters;
  options.properties =
    kind === 'directory'
      ? ['openDirectory', 'createDirectory']
      : ['openFile', ...('multiple' in request && request.multiple ? (['multiSelections'] as const) : [])];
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
 * dialogs), every path for the core to read (open), write (save) or export into (directory). Key, tool, command and
 * folder pickers don't ask, so they grant nothing. The core checks the real path again.
 */
export function dialogGrants(
  request: { filters?: readonly { extensions: readonly string[] }[]; grant?: boolean },
  kind: keyof typeof GRANT_OF,
  paths: readonly string[],
): { access: FileGrantAccess; paths: string[] }[] {
  const grants: { access: FileGrantAccess; paths: string[] }[] = [];
  const sql = kind === 'directory' ? [] : sqlFileGrants(request, paths);
  if (sql.length > 0) grants.push({ access: 'sql', paths: sql });
  if (request.grant === true && paths.length > 0) grants.push({ access: GRANT_OF[kind], paths: [...paths] });
  return grants;
}

/** The longest file name the dialogs are given; most file systems allow 255. */
const FILE_NAME_MAX = 255;

/** Names Windows keeps for devices, also with an extension (`NUL.csv`); the core's export file names avoid them too. */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\s*\..*)?$/i;

/**
 * A file name from a renderer's `defaultPath`: its last segment by either separator, with no format characters (bidi
 * controls can disguise an extension: `report<RLO>vsc.exe` shows as `reportexe.csv`), no characters Windows refuses or
 * control characters, no leading dots (no hidden dotfile) or trailing dots and spaces, a Windows device name prefixed
 * with `_`, and at most FILE_NAME_MAX UTF-16 code units, never half a surrogate pair. Null when nothing is left.
 */
export function cleanFileName(value: string | undefined): string | null {
  const name = (value?.split(/[\\/]/).pop() ?? '').replace(/\p{Cf}/gu, '').replace(/[<>:"|?*\p{Cc}]/gu, '_');
  const trimmed = name.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  const safe = WINDOWS_DEVICE.test(trimmed) ? `_${trimmed}` : trimmed;
  const cut = safe.slice(0, FILE_NAME_MAX);
  const clean = (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).replace(/[.\s]+$/, '');
  return clean === '' ? null : clean;
}

/**
 * Where a dialog opens (review of #102). A dialog that grants never takes a folder from the renderer, which could aim it
 * at ~/Library/LaunchAgents or preselect ~/.ssh/id_ed25519 for one Enter press: a save dialog keeps a clean file name
 * from `defaultPath`, and every granting dialog opens in the folder the last one returned (`lastFolder`), or where the
 * system chooses. Dialogs that grant nothing (the SQL file dialogs: a tab's folder) open where they ask.
 */
export function dialogDefaultPath(
  request: { defaultPath?: string; grant?: boolean },
  kind: keyof typeof GRANT_OF,
  lastFolder: string | null,
): string | undefined {
  if (request.grant !== true) return request.defaultPath;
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

/** The folder a granting dialog's result leaves for the next one: the folder chosen, or the chosen file's. */
export function lastGrantedFolder(
  request: { grant?: boolean },
  kind: keyof typeof GRANT_OF,
  paths: readonly string[],
  previous: string | null,
): string | null {
  const [first] = paths;
  if (request.grant !== true || first === undefined) return previous;
  return kind === 'directory' ? first : path.dirname(first);
}

export function openResult(result: { canceled: boolean; filePaths: string[] }): string[] | null {
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths;
}

export function saveResult(result: { canceled: boolean; filePath?: string }): string | null {
  return result.canceled || !result.filePath ? null : result.filePath;
}
