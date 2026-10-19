import type { OpenDialogOptions } from 'electron';

import type { OpenDirectoryOptions, OpenFileOptions } from '../shared/validate';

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

export function openResult(result: { canceled: boolean; filePaths: string[] }): string[] | null {
  return result.canceled || result.filePaths.length === 0 ? null : result.filePaths;
}

export function saveResult(result: { canceled: boolean; filePath?: string }): string | null {
  return result.canceled || !result.filePath ? null : result.filePath;
}
