import type { SqlFileEol } from '@suite/contracts';

// Paths as the renderer shows and compares them (database 1.x §6.1). The renderer never touches the file system: these
// only split and join strings the core and the native dialogs handed it, in either separator.

export type Platform = 'darwin' | 'win32' | 'linux';

/** macOS and Windows file systems ignore case by default, so "already open" does too (§6.5). */
export const ignoresCase = (platform: Platform): boolean => platform !== 'linux';

export function samePath(a: string, b: string, platform: Platform): boolean {
  return ignoresCase(platform) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

const lastSeparator = (path: string): number => Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));

/** `orders.sql` of `/q/reports/orders.sql`. */
export const fileName = (path: string): string => path.slice(lastSeparator(path) + 1);

/** `/q/reports` of `/q/reports/orders.sql`; the root stays the root. */
export function folderOf(path: string): string {
  const at = lastSeparator(path);
  if (at <= 0) return path.slice(0, at + 1) || path;
  // `C:\orders.sql` → `C:\`.
  return /^[A-Za-z]:$/.test(path.slice(0, at)) ? path.slice(0, at + 1) : path.slice(0, at);
}

/** `reports` of `/q/reports/orders.sql`. */
export const folderName = (path: string): string => fileName(folderOf(path)) || folderOf(path);

export function joinPath(folder: string, name: string, platform: Platform): string {
  const separator = platform === 'win32' ? '\\' : '/';
  return /[\\/]$/.test(folder) ? `${folder}${name}` : `${folder}${separator}${name}`;
}

/** The path with the home folder as `~` (§6.1), for tooltips. */
export function tildePath(path: string, home: string | null): string {
  if (!home) return path;
  const trimmed = home.replace(/[\\/]+$/, '');
  return path.startsWith(trimmed) && /^[\\/]/.test(path.slice(trimmed.length))
    ? `~${path.slice(trimmed.length)}`
    : path;
}

/** New files get the platform's line endings (coordinator decision 5). */
export const platformEol = (platform: Platform): SqlFileEol => (platform === 'win32' ? 'crlf' : 'lf');
