import { ClickHouseError } from '@clickhouse/client-web';
import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

import { openClient, type ChClient } from './client';
import { endpointOf, mayBeTunnelled } from './endpoint';
import { clickhouseError } from './errors';
import { ClickhouseSession } from './session';
import { parseSettings } from './settings';
import { SessionState } from './state';

// Connecting (WP 5.5 plan §2.5): no server session to open, so connect asks the server two things. First, with no
// settings at all, so that a `readonly = 1` user can answer it: the version, the zone, the profile's `readonly`, the
// user and the database. Then, sent with `readonly = 2` (unless the profile sets it), the table functions the server
// marks as not allowed when read-only, which read-only sessions refuse; that request also shows whether the profile's
// constraints let a request set `readonly`. Without `params.fetch` nothing is sent: the global fetch is never used.

/** 25.3, the first LTS with JSONCompactEachRowWithProgress. */
const OLDEST = 250_300;
const PROBE =
  "SELECT version(), timezone(), getSetting('readonly'), currentUser(), currentDatabase() FORMAT JSONCompact";
const OUTSIDE = 'SELECT name FROM system.table_functions WHERE allow_readonly = 0 FORMAT JSONCompact';
const NO_READONLY_WARNING =
  'This ClickHouse user’s settings constraints don’t allow readonly; reads run without it.';

/** `26.8.36.3` → 260836: major·10000 + minor·100 + min(patch, 99). */
export function versionNumberOf(version: string): number | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return null;
  return Number(match[1]) * 10_000 + Number(match[2]) * 100 + Math.min(Number(match[3]), 99);
}

/** The most a connect answer may hold: a version row, or the server's list of table functions. */
const MAX_CONNECT_ANSWER = 4 * 1024 * 1024;

/** A whole answer as text, refused past MAX_CONNECT_ANSWER: chFetch caps lines, not answers. */
async function boundedText(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > MAX_CONNECT_ANSWER) {
      await reader.cancel();
      throw suiteError('QUERY_ERROR', 'The server’s answer couldn’t be read.');
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** The rows of a JSONCompact answer. */
async function jsonCompact(
  client: ChClient,
  sql: string,
  settings: Record<string, string>,
  signal: AbortSignal,
): Promise<unknown[][]> {
  const { body } = await client.exec(sql, { queryId: crypto.randomUUID(), settings, signal });
  const text = await boundedText(body);
  let data: unknown;
  try {
    data = (JSON.parse(text) as { data?: unknown }).data;
  } catch {
    data = null;
  }
  if (!Array.isArray(data)) throw suiteError('QUERY_ERROR', 'The server’s answer couldn’t be read.');
  return data.filter((row): row is unknown[] => Array.isArray(row));
}

/** Constraints that forbid changing `readonly`: SETTING_CONSTRAINT_VIOLATION, or READONLY, naming it. */
const refusesReadonly = (error: unknown): boolean =>
  error instanceof ClickHouseError &&
  (error.code === '452' || error.code === '164') &&
  /readonly/i.test(error.message);

async function outsideFunctions(
  client: ChClient,
  profileReadOnly: 0 | 2,
  signal: AbortSignal,
): Promise<{ names: Set<string>; readsAtReadonly: boolean }> {
  const names = (rows: unknown[][]) => new Set(rows.map(([name]) => String(name).toLowerCase()));
  if (profileReadOnly === 2)
    return { names: names(await jsonCompact(client, OUTSIDE, {}, signal)), readsAtReadonly: true };
  try {
    return {
      names: names(await jsonCompact(client, OUTSIDE, { readonly: '2' }, signal)),
      readsAtReadonly: true,
    };
  } catch (error) {
    if (!refusesReadonly(error)) throw error;
    return { names: names(await jsonCompact(client, OUTSIDE, {}, signal)), readsAtReadonly: false };
  }
}

export async function connectClickhouse(
  params: ConnectParams,
  signal: AbortSignal,
): Promise<ClickhouseSession> {
  if (!params.fetch)
    throw suiteError(
      'INTERNAL',
      'This core can’t open HTTP connections: it gave the ClickHouse driver no fetch.',
    );
  const endpoint = endpointOf(params);
  const settings = parseSettings(params.options.settings);
  const connecting = AbortSignal.any([signal, AbortSignal.timeout(params.connectTimeoutMs)]);
  let during: AbortSignal | null = connecting;
  const client = openClient(params, endpoint, () => during);
  const database = params.database === null || params.database === '' ? null : params.database;
  try {
    const [probe] = await jsonCompact(client, PROBE, database === null ? {} : { database }, connecting);
    const [version, zone, readonly, , current] = probe ?? [];
    if (typeof version !== 'string') throw suiteError('QUERY_ERROR', 'The server’s answer couldn’t be read.');
    const versionNumber = versionNumberOf(version);
    if (versionNumber === null || versionNumber < OLDEST)
      throw suiteError('UNSUPPORTED', 'ClickHouse 25.3 or later is needed.', {
        detail: `The server is ${version}.`,
      });
    const level = Number(readonly);
    if (level === 1)
      throw suiteError(
        'UNSUPPORTED',
        'This ClickHouse user is read-only with readonly = 1, which lets a client change no settings, so this connection can’t ask for exact values.',
        { hint: 'Use a user with readonly = 2, which is read-only too.' },
      );
    const profileReadOnly = level === 2 ? 2 : 0;
    const outside = await outsideFunctions(client, profileReadOnly, connecting);
    during = null;
    const host = (params.host ?? '').toLowerCase();
    return new ClickhouseSession({
      client,
      server: {
        version,
        versionNumber,
        flavor: host.endsWith('.clickhouse.cloud') ? 'cloud' : null,
        managed: null,
      },
      state: new SessionState({
        database: database ?? (typeof current === 'string' && current !== '' ? current : 'default'),
        settings,
        readOnly: params.readOnly || profileReadOnly === 2,
        profileReadOnly,
        readsAtReadonly: outside.readsAtReadonly,
        outsideFunctions: outside.names,
      }),
      serverZone: typeof zone === 'string' && zone !== '' ? zone : 'UTC',
      password: params.password,
      statementTimeoutMs: params.statementTimeoutMs,
      connectTimeoutMs: params.connectTimeoutMs,
      warnings: outside.readsAtReadonly ? [] : [NO_READONLY_WARNING],
    });
  } catch (error) {
    await client.close().catch(() => undefined);
    if (signal.aborted) throw suiteError('CANCELLED', 'Connecting was cancelled');
    if (connecting.aborted)
      throw suiteError('CONNECTION_TIMEOUT', 'The ClickHouse server didn’t answer in time.', {
        retryable: true,
        hint: 'A ClickHouse Cloud service that was idle wakes on the first request: try again.',
      });
    throw clickhouseError(error, {
      sql: null,
      password: params.password,
      connecting: true,
      tunnelHint: mayBeTunnelled(params),
    });
  }
}
