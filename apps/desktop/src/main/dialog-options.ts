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

export function openResult(result: { canceled: boolean; filePaths: string[] }): string[] | null {
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths;
}

export function saveResult(result: { canceled: boolean; filePath?: string }): string | null {
  return result.canceled || !result.filePath ? null : result.filePath;
}
