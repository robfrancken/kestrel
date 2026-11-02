// A fake ClickHouse HTTP interface for tests without Docker (WP 5.5 plan §9): a `fetch` function, handed to the
// driver as ConnectParams.fetch, that records every call and answers from a script. By default it answers the
// connect probe, the outside-function list, `EXISTS DATABASE`, `KILL QUERY` and any other statement (one row, `1`).
// A test replaces the next answer with `replyNext`, or every answer with `answer`.

export interface FakeCall {
  url: URL;
  method: string;
  headers: Headers;
  body: string;
  signal: AbortSignal | null;
  /** The statement: the body, as client-web sends it. */
  sql: string;
  /** The URL parameters, without `query_id`. */
  settings: Record<string, string>;
}

export interface Reply {
  /** Lines of JSONCompactEachRowWithProgress (objects are JSON-encoded) or raw text, one chunk each. */
  lines?: (object | string)[];
  /** Raw chunks instead of lines. */
  chunks?: (string | Uint8Array)[];
  /** A pause before each chunk, in ms. */
  pauseMs?: number;
  status?: number;
  headers?: Record<string, string>;
  /** A ClickHouse error: the HTTP status 500 and the exception code header, with this code and message. */
  error?: { code: number; message: string; type?: string; status?: number };
  /** fetch rejects with this, as a network failure does. */
  reject?: Error;
  /** The body errors with this after its chunks. */
  failAfter?: Error;
  /** The answer never comes: only the request's signal ends it. */
  hang?: boolean;
}

export interface FakeOptions {
  version?: string;
  timezone?: string;
  /** The user's profile `readonly`. */
  readonly?: 0 | 1 | 2;
  outside?: string[];
  answer?: (call: FakeCall) => Reply | null;
}

export interface FakeClickhouse {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  calls: FakeCall[];
  replyNext(reply: Reply): void;
  /** How many chunks the driver has pulled from answers' bodies so far. */
  pulls(): number;
}

const encoder = new TextEncoder();

/** A JSONCompact answer, as the probe and the outside-function list ask for. */
export const jsonCompact = (meta: [string, string][], data: unknown[][]): Reply => ({
  chunks: [JSON.stringify({ meta: meta.map(([name, type]) => ({ name, type })), data, rows: data.length })],
});

/** JSONCompactEachRowWithProgress lines: meta, then the rows. */
export const rowsReply = (meta: [string, string][], rows: unknown[][], extra: object[] = []): Reply => ({
  lines: [{ meta: meta.map(([name, type]) => ({ name, type })) }, ...rows.map((row) => ({ row })), ...extra],
  headers: { 'x-clickhouse-format': 'JSONCompactEachRowWithProgress' },
});

const abortError = () => new DOMException('This operation was aborted', 'AbortError');

function bodyOf(reply: Reply, signal: AbortSignal | null, onPull: () => void): ReadableStream<Uint8Array> {
  const chunks = [
    ...(reply.chunks ?? []),
    ...(reply.lines ?? []).map((line) => `${typeof line === 'string' ? line : JSON.stringify(line)}\n`),
  ].map((chunk) => (typeof chunk === 'string' ? encoder.encode(chunk) : chunk));
  let at = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      onPull();
      if (reply.pauseMs !== undefined && at < chunks.length)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, reply.pauseMs);
          signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
        });
      if (signal?.aborted) return controller.error(abortError());
      const chunk = chunks[at++];
      if (chunk !== undefined) return controller.enqueue(chunk);
      if (reply.failAfter !== undefined) return controller.error(reply.failAfter);
      controller.close();
    },
  });
}

function defaultReply(call: FakeCall, options: FakeOptions): Reply {
  const { sql } = call;
  if (sql.startsWith('SELECT version()'))
    return jsonCompact(
      [
        ['version()', 'String'],
        ['timezone()', 'String'],
        ["getSetting('readonly')", 'UInt8'],
        ['currentUser()', 'String'],
        ['currentDatabase()', 'String'],
      ],
      [
        [
          options.version ?? '26.8.36.3',
          options.timezone ?? 'UTC',
          options.readonly ?? 0,
          'suite',
          'default',
        ],
      ],
    );
  if (sql.includes('system.table_functions'))
    return jsonCompact(
      [['name', 'String']],
      (options.outside ?? ['url', 's3', 'remote']).map((name) => [name]),
    );
  if (sql.startsWith('KILL QUERY')) return { chunks: [] };
  if (sql.startsWith('EXISTS DATABASE')) return rowsReply([['result', 'UInt8']], [[1]]);
  return rowsReply([['1', 'UInt8']], [[1]]);
}

export function fakeClickhouse(options: FakeOptions = {}): FakeClickhouse {
  const calls: FakeCall[] = [];
  const queued: Reply[] = [];
  let pulled = 0;
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const parsed = new URL(url);
    const settings = Object.fromEntries([...parsed.searchParams].filter(([key]) => key !== 'query_id'));
    const body = typeof init.body === 'string' ? init.body : '';
    const signal = init.signal ?? null;
    const call: FakeCall = {
      url: parsed,
      method: init.method ?? 'GET',
      headers: new Headers(init.headers),
      body,
      signal,
      sql: body.trim(),
      settings,
    };
    calls.push(call);
    const reply = queued.shift() ?? options.answer?.(call) ?? defaultReply(call, options);
    if (signal?.aborted) throw abortError();
    if (reply.reject !== undefined) throw reply.reject;
    if (reply.hang === true)
      return new Promise<Response>((_, reject) =>
        signal?.addEventListener('abort', () => reject(abortError()), { once: true }),
      );
    if (reply.error !== undefined) {
      const { code, message, type = 'SOME_ERROR', status = 500 } = reply.error;
      return new Response(`Code: ${code}. DB::Exception: ${message}. (${type}) (version 26.8.36.3)\n`, {
        status,
        headers: { 'x-clickhouse-exception-code': String(code) },
      });
    }
    return new Response(
      bodyOf(reply, signal, () => pulled++),
      {
        status: reply.status ?? 200,
        headers: reply.headers ?? {},
      },
    );
  };
  return {
    fetch,
    calls,
    replyNext: (reply) => queued.push(reply),
    pulls: () => pulled,
  };
}
