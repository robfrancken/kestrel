import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import type { ProjectFacts } from '@suite/contracts';

// Suite integration design §3.1: facts about a Project's folder. Detection only reads files: it never runs project
// code, php, composer or git. A missing or malformed file gives null facts, never an error.

/** Files bigger than this are not project metadata; they are skipped rather than read. */
const MAX_FILE_BYTES = 1024 * 1024;

/** The .env keys detection reads. DB_PASSWORD is deliberately absent: it is never read into memory here. */
const ENV_KEYS = ['DB_CONNECTION', 'DB_HOST', 'DB_PORT', 'DB_DATABASE', 'DB_USERNAME'] as const;

/** A regular file's text, or null when it is missing, not a file or bigger than `maxBytes`. */
export async function readSmall(file: string, maxBytes = MAX_FILE_BYTES): Promise<string | null> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > maxBytes) return null;
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** Reads a small text file, or gives null. */
export type ReadText = (file: string) => Promise<string | null>;

/** A JSON file's top-level object, or null when it is missing, too big, malformed or not an object. */
export async function readJsonObject(
  file: string,
  read: ReadText = readSmall,
): Promise<Record<string, unknown> | null> {
  const text = await read(file);
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The value at `keys` in parsed JSON, or undefined where a level is missing. */
export const field = (value: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>(
    (current, key) =>
      typeof current === 'object' && current !== null ? (current as Record<string, unknown>)[key] : undefined,
    value,
  );

export const stringOrNull = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

/** The value of a `KEY=value` line: quotes removed, or an unquoted value cut at ` #`. */
function envValue(raw: string): string {
  const value = raw.trim();
  const quote = value[0];
  if ((quote === '"' || quote === "'") && value.indexOf(quote, 1) > 0)
    return value.slice(1, value.indexOf(quote, 1));
  return value.replace(/\s+#.*$/, '').trim();
}

/** Only the allow-listed keys of a .env file; every other line is skipped without keeping its value. */
export function parseEnv<K extends string>(text: string, keys: readonly K[]): Partial<Record<K, string>> {
  const wanted = new Set<string>(keys);
  const found: Partial<Record<K, string>> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    const key = match?.[1];
    if (key === undefined || !wanted.has(key)) continue;
    found[key as K] = envValue(match?.[2] ?? '');
  }
  return found;
}

/** The .env database settings: never its password (DB_PASSWORD is never read). */
export async function envDatabase(
  root: string,
  read: ReadText = readSmall,
): Promise<ProjectFacts['envDatabase']> {
  const text = await read(path.join(root, '.env'));
  if (text === null) return null;
  const env = parseEnv(text, ENV_KEYS);
  const driver = stringOrNull(env.DB_CONNECTION);
  if (driver === null) return null;
  const port = Number(env.DB_PORT);
  return {
    driver,
    host: stringOrNull(env.DB_HOST),
    port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : null,
    database: stringOrNull(env.DB_DATABASE),
    username: stringOrNull(env.DB_USERNAME),
  };
}

/** The git directory: `.git/`, or the one a `.git` file (a worktree or submodule) points at. */
async function gitDir(root: string): Promise<string | null> {
  const dotGit = path.join(root, '.git');
  try {
    if ((await stat(dotGit)).isDirectory()) return dotGit;
  } catch {
    return null;
  }
  const pointer = /^gitdir:\s*(.+)$/m.exec((await readSmall(dotGit)) ?? '')?.[1]?.trim();
  return pointer === undefined ? null : path.resolve(root, pointer);
}

/** The `url` of `[remote "origin"]` in a git config. */
function originUrl(config: string): string | null {
  let inOrigin = false;
  for (const line of config.split(/\r?\n/)) {
    const section = /^\s*\[(.+)\]\s*$/.exec(line);
    if (section) {
      inOrigin = /^remote\s+"origin"$/.test(section[1]?.trim() ?? '');
      continue;
    }
    const url = inOrigin ? /^\s*url\s*=\s*(.+?)\s*$/.exec(line) : null;
    if (url) return url[1] ?? null;
  }
  return null;
}

async function gitFacts(root: string): Promise<{ gitRemote: string | null; defaultBranch: string | null }> {
  const dir = await gitDir(root);
  if (dir === null) return { gitRemote: null, defaultBranch: null };
  const head = await readSmall(path.join(dir, 'HEAD'));
  const branch = head === null ? null : (/^ref:\s*refs\/heads\/(.+?)\s*$/m.exec(head)?.[1] ?? null);
  // A worktree's config lives in the main git directory, named by `commondir`.
  const common = (await readSmall(path.join(dir, 'commondir')))?.trim();
  const config =
    (await readSmall(path.join(dir, 'config'))) ??
    (common ? await readSmall(path.join(path.resolve(dir, common), 'config')) : null);
  return { gitRemote: config === null ? null : originUrl(config), defaultBranch: branch };
}

export async function detectProject(rootPath: string): Promise<ProjectFacts> {
  const [composer, pkg, git, database] = await Promise.all([
    readJsonObject(path.join(rootPath, 'composer.json')),
    readJsonObject(path.join(rootPath, 'package.json')),
    gitFacts(rootPath),
    envDatabase(rootPath),
  ]);
  return {
    laravel: field(composer, 'require', 'laravel/framework') !== undefined,
    phpConstraint: stringOrNull(field(composer, 'require', 'php')),
    nodeEngines: stringOrNull(field(pkg, 'engines', 'node')),
    gitRemote: git.gitRemote,
    defaultBranch: git.defaultBranch,
    envDatabase: database,
  };
}
