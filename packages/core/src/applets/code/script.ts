import { randomBytes } from 'node:crypto';

import type { CodeRecordedLevel, CodeWrite } from '@suite/contracts';

import { QUERY_FACTS_BODY } from '#core/capture/php/sources';
import type {} from '#core/store/sqlite/raw';

// Run-code design §3.2 and §10: the script a run pipes to `php` on stdin. A PHP-5.3-safe version check comes first
// (PHP compiles a whole file before running it, so 8.1 syntax in the same file would make an old PHP fail with a
// parse error instead of reporting phpTooOld), then the loader, then the call. The user's code and the options travel
// as base64, so nothing in them can break out of the script's PHP syntax. The loader evaluates with the query facts it
// shares with the capture hook (WP 13.20c) in one eval, so their frames are the loader's own and stay hidden.

/** Per-run caps the loader and the run manager enforce. */
export const CODE_RUN_LIMITS = {
  depth: 6,
  items: 500,
  bytes: 1_048_576,
  stringBytes: 10_240,
  queries: 1000,
  outputBytes: 2_097_152,
} as const;

export interface LoaderOptions {
  marker: string;
  /** The folder the loader bootstraps from; null runs plain PHP without autoload. */
  root: string | null;
  /** Query-lens design §5.1: how the loader protects the run. */
  level: CodeRecordedLevel;
  /** An Apply's dry-run writes: it commits only when its own writes equal them. Null for the other levels. */
  expectWrites: CodeWrite[] | null;
  /** A Dry run without the app's database layer stops before the code runs, unless this is true (levels.ts). */
  rollbackOptional: boolean;
  limits: typeof CODE_RUN_LIMITS;
  timeoutSeconds: number;
  scratchpadName: string;
}

/** A fresh per-run marker: 32 hex characters. */
export function newMarker(): string {
  return randomBytes(16).toString('hex');
}

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

// The loader ships inside the bundle as text, through Vite's `?raw` (like the store's SQL migrations).
const LOADER_SOURCE = Object.values(
  import.meta.glob<string>('./loader/loader.php', { eager: true, query: '?raw', import: 'default' }),
)[0];
if (LOADER_SOURCE === undefined) throw new Error('The PHP loader is missing from the bundle');

/** The loader's source, after the query facts it uses, without either opening tag, ready for eval. */
export const LOADER_BODY = `${QUERY_FACTS_BODY}\n${LOADER_SOURCE.replace(/^\s*<\?php\b/, '')}`;

export function buildScript(code: string, options: LoaderOptions): string {
  if (!/^[0-9a-f]{32}$/.test(options.marker)) throw new Error('A run marker is 32 hex characters');
  const tooOld = `'{"type":"status","code":"phpTooOld","detail":"' . PHP_VERSION . '"}'`;
  return [
    '<?php',
    `if (PHP_VERSION_ID < 80100) { fwrite(STDOUT, "\\x1e" . '${options.marker}' . "\\x1f" . ${tooOld} . "\\n"); exit(0); }`,
    `eval(base64_decode('${base64(LOADER_BODY)}'));`,
    `\\SuiteCode\\run(base64_decode('${base64(code)}'), json_decode(base64_decode('${base64(JSON.stringify(options))}'), true));`,
    '',
  ].join('\n');
}
