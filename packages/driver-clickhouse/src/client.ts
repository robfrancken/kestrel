import {
  ClickHouseLogLevel,
  createClient,
  type ClickHouseSettings,
  type Logger,
} from '@clickhouse/client-web';
import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

import type { Endpoint } from './endpoint';
import { chFetch } from './fetch';

// A thin wrapper around client-web (WP 5.5 plan §2.1): `exec` for every statement, with the body left as a stream, and
// `kill` for KILL QUERY. The client gets the gate's fetch through chFetch and no credentials; its own timeout is the
// largest timer, because the driver's timers bound connects and statements; nothing is compressed, so the line cap
// counts what arrives; and nothing it logs reaches the console. client-web replaces `abort_signal.onabort`, so each
// request gets a fresh AbortController that nothing else listens on.

export interface ExecRequest {
  queryId: string;
  /** URL parameters: the database, the settings and the driver's own. */
  settings: Record<string, string>;
  /** Query parameters by name, already in ClickHouse's escaped text form; sent as `param_<name>`. */
  params?: Record<string, string>;
  role?: string | null;
  signal: AbortSignal;
}

export interface ExecAnswer {
  body: ReadableStream<Uint8Array>;
  /** `X-ClickHouse-Format`: the format the server wrote, when it wrote one. */
  format: string | null;
  summary: Record<string, string> | null;
}

export interface ChClient {
  exec(sql: string, request: ExecRequest): Promise<ExecAnswer>;
  /** KILL QUERY for one of the driver's own query ids, with nothing of the session's state. */
  kill(queryId: string, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

/** setTimeout's largest delay: client-web's own request timeout never fires. */
export const LARGEST_TIMER_MS = 2_147_483_647;

const QUERY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** client-web logs even at level OFF in one place (a URL overriding its config): this writes nowhere. */
class SilentLogger implements Logger {
  trace(): void {}
  debug(): void {}
  info(): void {}
  warn(): void {}
  error(): void {}
}

/** A fresh signal for one request, aborted with the caller's. */
function ownSignal(signal: AbortSignal): AbortSignal {
  if (signal.aborted) throw suiteError('CANCELLED', 'Cancelled before it started');
  const controller = new AbortController();
  signal.addEventListener('abort', () => controller.abort(), { once: true });
  return controller.signal;
}

export function openClient(
  params: ConnectParams,
  endpoint: Endpoint,
  connecting: () => AbortSignal | null,
): ChClient {
  if (!params.fetch)
    throw suiteError(
      'INTERNAL',
      'This core can’t open HTTP connections: it gave the ClickHouse driver no fetch.',
    );
  const fetch = chFetch(params.fetch, endpoint.baseUrl, connecting, {
    user: params.user === null || params.user === '' ? 'default' : params.user,
    password: params.password ?? '',
  });
  const client = createClient({
    url: endpoint.baseUrl.href,
    fetch,
    request_timeout: LARGEST_TIMER_MS,
    compression: { request: false, response: false },
    log: { level: ClickHouseLogLevel.OFF, LoggerClass: SilentLogger },
    clickhouse_settings: {},
  });
  return {
    async exec(sql, request) {
      const params = Object.entries(request.params ?? {}).map(([name, value]) => [`param_${name}`, value]);
      const result = await client.exec({
        query: sql,
        query_id: request.queryId,
        clickhouse_settings: { ...request.settings, ...Object.fromEntries(params) } as ClickHouseSettings,
        ...(request.role == null ? {} : { role: request.role }),
        abort_signal: ownSignal(request.signal),
      });
      const summary = (result.summary ?? null) as Record<string, string> | null;
      const format = result.response_headers['x-clickhouse-format'];
      const body = result.stream as ReadableStream<Uint8Array>;
      return { body, format: typeof format === 'string' ? format : null, summary };
    },
    async kill(queryId, signal) {
      if (!QUERY_ID.test(queryId)) throw suiteError('INTERNAL', 'Not one of this driver’s query ids');
      await client.command({
        query: `KILL QUERY WHERE query_id = '${queryId}' ASYNC`,
        abort_signal: ownSignal(signal),
      });
    },
    close: () => client.close(),
  };
}
