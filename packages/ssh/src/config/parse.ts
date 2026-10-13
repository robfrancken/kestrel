import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { suiteError } from '@suite/contracts';
import SSHConfig, { LineType, type Line } from 'ssh-config';

import { expandTilde, expandTokens } from './tokens';

// Reads an OpenSSH client config into a flat, ordered list of blocks. ssh-config parses the text; Include, the
// pattern rules and evaluation are ours, because the library's compute() runs `Match exec` commands and nslookup.

export type Condition =
  { kind: 'host'; patterns: string[] } | { kind: 'match'; criteria: { name: string; value: string }[] };

export interface ConfigDirective {
  /** Lower-case directive name. */
  name: string;
  values: string[];
}

/** Directives that apply when every condition holds (the enclosing Host/Match, and any around an Include). */
export interface ConfigBlock {
  conditions: Condition[];
  directives: ConfigDirective[];
}

export interface LoadOptions {
  homeDir: string;
  localUser: string;
}

/** OpenSSH's own limit on nested Include. */
const MAX_INCLUDE_DEPTH = 16;

const isNotFound = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';

/** The blocks of the config file at `file`; a missing file is an empty config. */
export async function loadConfig(file: string, options: LoadOptions): Promise<ConfigBlock[]> {
  const blocks: ConfigBlock[] = [];
  const text = await readText(file);
  if (text !== null) await walk(parseText(text, file), [], blocks, options, [file]);
  return blocks;
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (isNotFound(error)) return null;
    throw suiteError('SSH_CONFIG_ERROR', `Could not read ssh config ${file}: ${(error as Error).message}`);
  }
}

function parseText(text: string, file: string): Line[] {
  try {
    return [...SSHConfig.parse(text)];
  } catch (error) {
    throw suiteError('SSH_CONFIG_ERROR', `Could not parse ssh config ${file}: ${(error as Error).message}`);
  }
}

function valuesOf(value: string | { val: string }[]): string[] {
  return typeof value === 'string' ? [value] : value.map(({ val }) => val);
}

function conditionOf(line: Line & { type: LineType.DIRECTIVE }): Condition {
  if (/^host$/i.test(line.param)) return { kind: 'host', patterns: valuesOf(line.value) };
  const criteria: { name: string; value: string }[] = [];
  if ('criteria' in line) {
    for (const [name, value] of Object.entries(line.criteria)) {
      criteria.push({ name: name.toLowerCase(), value: valuesOf(value).join(',') });
    }
  }
  return { kind: 'match', criteria };
}

async function walk(
  lines: Line[],
  conditions: Condition[],
  blocks: ConfigBlock[],
  options: LoadOptions,
  stack: string[],
): Promise<void> {
  for (const line of lines) {
    if (line.type !== LineType.DIRECTIVE) continue;
    if ('config' in line) {
      await walk([...line.config], [...conditions, conditionOf(line)], blocks, options, stack);
      continue;
    }
    if (/^include$/i.test(line.param)) {
      for (const pattern of valuesOf(line.value)) {
        for (const file of await expandInclude(pattern, options)) {
          if (stack.includes(file) || stack.length >= MAX_INCLUDE_DEPTH) {
            throw suiteError('SSH_CONFIG_ERROR', `ssh config Include loop or nesting too deep at ${file}`);
          }
          const text = await readText(file);
          if (text !== null) await walk(parseText(text, file), conditions, blocks, options, [...stack, file]);
        }
      }
      continue;
    }
    let block = blocks.at(-1);
    if (block?.conditions !== conditions) {
      block = { conditions, directives: [] };
      blocks.push(block);
    }
    block.directives.push({ name: line.param.toLowerCase(), values: valuesOf(line.value) });
  }
}

/** Include paths: `~` and `%d`/`%u` expanded, relative to ~/.ssh, with `*` and `?` globs (sorted, like glob(3)). */
async function expandInclude(pattern: string, options: LoadOptions): Promise<string[]> {
  const expanded = expandTokens(expandTilde(pattern, options.homeDir), options);
  const absolute = path.isAbsolute(expanded) ? expanded : path.join(options.homeDir, '.ssh', expanded);
  const { root } = path.parse(absolute);
  let candidates = [root];
  for (const segment of absolute
    .slice(root.length)
    .split(/[\\/]+/)
    .filter(Boolean)) {
    if (!/[*?]/.test(segment)) {
      candidates = candidates.map((dir) => path.join(dir, segment));
      continue;
    }
    const next: string[] = [];
    for (const dir of candidates) {
      let names: string[];
      try {
        names = await readdir(dir);
      } catch {
        continue;
      }
      for (const name of names.sort()) {
        if (!name.startsWith('.') && matchPattern(segment, name, false)) next.push(path.join(dir, name));
      }
    }
    candidates = next;
  }
  return candidates;
}

/** One ssh_config(5) PATTERN: `*` is any run of characters, `?` exactly one. */
export function matchPattern(pattern: string, text: string, ignoreCase: boolean): boolean {
  const source = pattern
    .split('')
    .map((char) => (char === '*' ? '.*' : char === '?' ? '.' : char.replace(/[\\^$.|+()[\]{}]/g, '\\$&')))
    .join('');
  return new RegExp(`^${source}$`, ignoreCase ? 'i' : '').test(text);
}

/** A PATTERN-LIST: matches when any pattern matches and no negated (`!`) pattern does. */
export function matchPatternList(patterns: string[], text: string, ignoreCase: boolean): boolean {
  let matched = false;
  for (const entry of patterns.flatMap((pattern) => pattern.split(','))) {
    if (entry.startsWith('!')) {
      if (matchPattern(entry.slice(1), text, ignoreCase)) return false;
    } else if (entry !== '' && matchPattern(entry, text, ignoreCase)) {
      matched = true;
    }
  }
  return matched;
}
