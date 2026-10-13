import { homedir } from 'node:os';
import { join } from 'node:path';

import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

import type { OpenOptions } from './worker/protocol';

// ConnectParams → the worker's OpenOptions (WP 1.3 items 1 and 2): `file`, `readOnly`, and the `options.*` fields
// with their defaults (create false, foreignKeys on, busyTimeoutMs 5000).

const DEFAULT_BUSY_TIMEOUT_MS = 5000;

function flag(value: string | undefined, fallback: boolean, name: string): boolean {
  if (value === undefined || value === '') return fallback;
  const word = value.trim().toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(word)) return true;
  if (['0', 'false', 'off', 'no'].includes(word)) return false;
  throw suiteError('INVALID_INPUT', `The option ${name} must be true or false`);
}

function busyTimeout(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return DEFAULT_BUSY_TIMEOUT_MS;
  if (!/^\d{1,9}$/.test(value.trim()))
    throw suiteError('INVALID_INPUT', 'The option busyTimeoutMs must be a number of milliseconds');
  return Number(value.trim());
}

/** `~` and `~/…` name the home folder; better-sqlite3 would treat them as a relative folder called `~`. */
function expandHome(file: string): string {
  if (file === '~') return homedir();
  if (file.startsWith('~/') || file.startsWith('~\\')) return join(homedir(), file.slice(2));
  return file;
}

export function openOptions(params: ConnectParams): OpenOptions {
  const file = params.file?.trim() ?? '';
  if (file === '') throw suiteError('INVALID_INPUT', 'A SQLite connection needs a database file');
  return {
    file: expandHome(file),
    readOnly: params.readOnly,
    create: flag(params.options.create, false, 'create'),
    foreignKeys: flag(params.options.foreignKeys, true, 'foreignKeys'),
    busyTimeoutMs: busyTimeout(params.options.busyTimeoutMs),
  };
}
