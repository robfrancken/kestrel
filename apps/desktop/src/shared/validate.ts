import {
  MenuModelSchema,
  OpenRequestSchema,
  type MenuModel,
  type OpenDirectoryGrant,
  type OpenFileGrant,
  type OpenRequest,
  type SaveFileGrant,
} from '@suite/contracts';

// Argument checks for the preload API (spec 01 §7: "the main process validates every argument"). The preload runs
// them before anything reaches IPC, and the main process runs them again on what arrives, since a compromised page
// could send IPC of its own. Each returns the value narrowed to its type or throws a TypeError.

const MAX_TEXT = 1000;
const MAX_PATH = 4096;
const MAX_URL = 8192;
const MAX_FILTERS = 50;
const MAX_MENU_JSON = 512 * 1024;

export type FileFilter = { name: string; extensions: string[] };
/** `grant` (ROB-99): main grants the core what the user picks (main/dialog-options.ts `dialogGrants`). */
export interface OpenFileOptions {
  title?: string;
  defaultPath?: string;
  filters?: FileFilter[];
  multiple?: boolean;
  grant?: boolean | OpenFileGrant;
}
export interface SaveFileOptions {
  title?: string;
  defaultPath?: string;
  filters?: FileFilter[];
  grant?: boolean | SaveFileGrant;
}
export interface OpenDirectoryOptions {
  title?: string;
  grant?: boolean | OpenDirectoryGrant;
}

function fail(what: string): never {
  throw new TypeError(`Invalid argument: ${what}`);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], what: string): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) fail(`${what} has an unknown field "${key}"`);
}

export function text(value: unknown, what: string, max = MAX_TEXT): string {
  if (typeof value !== 'string' || value.length > max)
    fail(`${what} must be a string of at most ${max} characters`);
  return value;
}

function optionalText(value: unknown, what: string, max = MAX_TEXT): string | undefined {
  return value === undefined ? undefined : text(value, what, max);
}

export function filePath(value: unknown, what = 'path'): string {
  const path = text(value, what, MAX_PATH);
  if (path === '' || path.includes('\0')) fail(`${what} must be a non-empty path`);
  return path;
}

/**
 * An absolute path in a form some OS uses: POSIX `/…`, a drive `C:\…` or `C:/…`, or UNC `\\server\…`. A regex,
 * because the sandboxed preload can't load `node:path`.
 */
export function absolutePath(value: unknown, what = 'path'): string {
  const path = filePath(value, what);
  if (!/^(\/|[A-Za-z]:[\\/]|\\\\[^\\])/.test(path)) fail(`${what} must be an absolute path`);
  return path;
}

export function url(value: unknown): string {
  return text(value, 'url', MAX_URL);
}

function filters(value: unknown): FileFilter[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_FILTERS) fail('filters must be an array');
  return value.map((filter: unknown) => {
    if (!isRecord(filter)) fail('a filter must be an object');
    onlyKeys(filter, ['name', 'extensions'], 'filter');
    const extensions = filter['extensions'];
    if (!Array.isArray(extensions) || extensions.length > MAX_FILTERS)
      fail('filter.extensions must be an array');
    return {
      name: text(filter['name'], 'filter.name'),
      extensions: extensions.map((ext: unknown) => {
        if (typeof ext !== 'string' || !/^(\*|[\w-]{1,32})$/.test(ext)) fail('a filter extension');
        return ext;
      }),
    };
  });
}

function options(value: unknown, allowed: readonly string[], what: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (!isRecord(value)) fail(`${what} must be an object`);
  onlyKeys(value, allowed, what);
  return value;
}

/** Copies only the fields that are set, so an absent option stays absent (exactOptionalPropertyTypes-safe). */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

function optionalBoolean(value: unknown, what: string): boolean | undefined {
  if (value !== undefined && typeof value !== 'boolean') fail(`${what} must be a boolean`);
  return value;
}

/** `true`, `false`, or one of the purposes this dialog offers (ROB-121); anything else is refused. */
function grantOption<T extends string>(value: unknown, purposes: readonly T[]): boolean | T | undefined {
  if (value === undefined || typeof value === 'boolean') return value;
  if (typeof value === 'string' && (purposes as readonly string[]).includes(value)) return value as T;
  return fail(`grant must be a boolean or one of ${purposes.join(', ')}`);
}

export function openFileOptions(value: unknown): OpenFileOptions {
  const o = options(value, ['title', 'defaultPath', 'filters', 'multiple', 'grant'], 'openFile options');
  return defined({
    title: optionalText(o['title'], 'title'),
    defaultPath: o['defaultPath'] === undefined ? undefined : absolutePath(o['defaultPath'], 'defaultPath'),
    filters: filters(o['filters']),
    multiple: optionalBoolean(o['multiple'], 'multiple'),
    grant: grantOption(o['grant'], ['import', 'database', 'key', 'plugin'] as const),
  });
}

export function saveFileOptions(value: unknown): SaveFileOptions {
  const o = options(value, ['title', 'defaultPath', 'filters', 'grant'], 'saveFile options');
  return defined({
    title: optionalText(o['title'], 'title'),
    defaultPath: o['defaultPath'] === undefined ? undefined : filePath(o['defaultPath'], 'defaultPath'),
    filters: filters(o['filters']),
    grant: grantOption(o['grant'], ['database'] as const),
  });
}

export function openDirectoryOptions(value: unknown): OpenDirectoryOptions {
  const o = options(value, ['title', 'grant'], 'openDirectory options');
  return defined({
    title: optionalText(o['title'], 'title'),
    grant: grantOption(o['grant'], ['project', 'sync'] as const),
  });
}

export function newWindowOptions(value: unknown): { connectionId?: string } {
  const o = options(value, ['connectionId'], 'newWindow options');
  return defined({ connectionId: optionalText(o['connectionId'], 'connectionId', 200) });
}

/** `null`, or a plain CSS colour: hex, or rgb()/hsl()/oklch() with numbers only. */
export function accent(value: unknown): string | null {
  if (value === null) return null;
  const color = text(value, 'accent', 64);
  if (!/^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab)\([\d\s.,%/-]+\))$/i.test(color.trim()))
    fail('accent colour');
  return color.trim();
}

/** The theme background as '#rrggbb' only, lower-cased: nothing a window could load or evaluate. */
export function background(value: unknown): string {
  const color = text(value, 'background', 7);
  if (!/^#[0-9a-f]{6}$/i.test(color)) fail('background colour');
  return color.toLowerCase();
}

export function menuModel(value: unknown): MenuModel {
  let size = 0;
  try {
    size = JSON.stringify(value).length;
  } catch {
    fail('menu model must be JSON data');
  }
  if (size > MAX_MENU_JSON) fail('menu model is too large');
  const parsed = MenuModelSchema.safeParse(value);
  if (!parsed.success) fail('menu model');
  return parsed.data;
}

export function openRequest(value: unknown): OpenRequest {
  const parsed = OpenRequestSchema.safeParse(value);
  if (!parsed.success) fail('open request');
  return parsed.data;
}

export function callback<T extends (...args: never[]) => unknown>(value: unknown): T {
  if (typeof value !== 'function') fail('callback must be a function');
  return value as T;
}
