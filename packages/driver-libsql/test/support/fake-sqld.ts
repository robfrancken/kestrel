import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Database from 'better-sqlite3';

// A fake libSQL server (sqld) for tests without Docker (plan §2.15): Hrana over HTTP, protocol 2 (JSON), behind a
// `fetch` function rather than a socket, so a test hands it to the driver as ConnectParams.fetch. Each namespace is a
// SQLite file; each Hrana stream is its own connection to it, as sqld's are. It copies what sqld does that the driver
// must cope with: batons and their sequence, streams expiring when idle, the token, namespaces from `x-namespace-bin`, the
// 10 MB response cap, "unsupported statement" for a PRAGMA with a value (outside sqld's short list) and for ATTACH,
// and one statement per execute. It answers GET /v3-protobuf with 404 unless a test makes it offer Hrana 3 over
// protobuf, which the driver must never take up (the security review of #251); that pipeline then answers HTTP 500,
// so a driver that took it up fails its test instead of freezing it. A test can also replace the next pipeline answer.

export interface FakeSqldOptions {
  /** The token every request must carry as `Authorization: Bearer <token>`; null accepts any. */
  token?: string | null;
  /** How long an unused stream lives; sqld's is 10 s. */
  idleMs?: number;
  /** The largest result one execute may return; sqld's default is 10 MB. */
  maxResponseBytes?: number;
  now?: () => number;
  /** A `base_url` every pipeline answer names: where hrana-client sends the stream's next requests. */
  baseUrl?: string | null;
  /** Answer GET /v3-protobuf with 200, as sqld does (its pipeline answers HTTP 500). */
  offerProtobuf?: boolean;
}

export interface SentRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface FakeSqld {
  fetch(url: string, init: RequestInit): Promise<Response>;
  createNamespace(name: string): void;
  dropNamespace(name: string): void;
  /** Every request, in order: what a test checks headers and URLs against. */
  readonly requests: SentRequest[];
  /** Expires every open stream at once, as sqld does to an idle one. */
  expireStreams(): void;
  /** Answers the next pipeline request with `reply` instead (an Error rejects, as fetch does), running nothing. */
  replyNext(reply: Response | Error): void;
  /** How many streams the server holds open. */
  openStreams(): number;
  close(): void;
}

/** A statement that waits this long before it answers, for cancel tests: `SELECT 1 /* fake:sleep 30000 *\/`. */
export const fakeSleepSql = (ms: number): string => `SELECT 1 AS slept /* fake:sleep ${ms} */`;

const SLEEP = /\/\* fake:sleep (\d+) \*\//;
/** A length-delimited field whose length decodes as -6: hrana-client 0.10.0's protobuf decoder loops on it forever. */
export const FREEZING_PROTOBUF = new Uint8Array([0x7a, 0xfa, 0xff, 0xff, 0xff, 0x0f]);
/** The pragmas sqld runs with a value (`pragma_kind`, src/query_analysis.rs); any other one is unsupported. */
const PRAGMAS_WITH_VALUE = new Set(['foreign_keys', 'defer_foreign_keys', 'user_version']);

interface Stream {
  db: Database.Database;
  seq: number;
  usedAt: number;
}

type HranaValue =
  | { type: 'null' }
  | { type: 'integer'; value: string }
  | { type: 'float'; value: number }
  | { type: 'text'; value: string }
  | { type: 'blob'; base64: string };

interface ExecuteRequest {
  type: 'execute';
  stmt: { sql?: string; args?: HranaValue[]; named_args?: { name: string; value: HranaValue }[] };
}
type StreamRequest = ExecuteRequest | { type: string };

class HranaError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * The namespace a request names, as libsql-server 0.24 reads it: `x-namespace-bin`, base64 without padding (plain
 * `x-namespace` is ignored), else `default`; null for a header that isn't such base64.
 */
function namespaceOf(headers: Headers): string | null {
  const encoded = headers.get('x-namespace-bin');
  if (encoded === null) return 'default';
  const name = Buffer.from(encoded, 'base64').toString('utf8');
  return name !== '' && Buffer.from(name).toString('base64').replace(/=+$/, '') === encoded ? name : null;
}

function fromHrana(value: HranaValue): unknown {
  switch (value.type) {
    case 'null':
      return null;
    case 'integer':
      return BigInt(value.value);
    case 'float':
      return value.value;
    case 'text':
      return value.value;
    case 'blob':
      return Buffer.from(value.base64, 'base64');
  }
}

function toHrana(value: unknown): HranaValue {
  if (value === null || value === undefined) return { type: 'null' };
  if (typeof value === 'bigint') return { type: 'integer', value: value.toString() };
  if (typeof value === 'number') return { type: 'float', value };
  if (typeof value === 'string') return { type: 'text', value };
  if (value instanceof Uint8Array) return { type: 'blob', base64: Buffer.from(value).toString('base64') };
  return { type: 'text', value: JSON.stringify(value) };
}

function refuseUnsupported(sql: string): void {
  const pragma = /^\s*PRAGMA\s+(?:\w+\.)?(\w+)\s*(=|\()/i.exec(sql);
  if (pragma && pragma[2] === '=' && !PRAGMAS_WITH_VALUE.has((pragma[1] ?? '').toLowerCase()))
    throw new HranaError(`unsupported statement: ${sql}`, 'SQL_PARSE_ERROR');
  if (/^\s*ATTACH\b/i.test(sql)) throw new HranaError(`unsupported statement: ${sql}`, 'SQL_PARSE_ERROR');
}

export function createFakeSqld(options: FakeSqldOptions = {}): FakeSqld {
  const token = options.token ?? null;
  const idleMs = options.idleMs ?? 10_000;
  const maxResponseBytes = options.maxResponseBytes ?? 10 * 1024 * 1024;
  const now = options.now ?? Date.now;
  const dir = mkdtempSync(join(tmpdir(), 'suite-fake-sqld-'));
  const namespaces = new Map<string, string>();
  const streams = new Map<number, Stream>();
  const expired = new Set<number>();
  const requests: SentRequest[] = [];
  const replies: (Response | Error)[] = [];
  let nextStream = 1;

  const createNamespace = (name: string): void => {
    const file = join(dir, `${name}.db`);
    new Database(file).close();
    namespaces.set(name, file);
  };
  createNamespace('default');

  const closeStream = (id: number): void => {
    streams.get(id)?.db.close();
    streams.delete(id);
  };

  const expireIdle = (): void => {
    for (const [id, stream] of streams)
      if (now() - stream.usedAt >= idleMs) {
        closeStream(id);
        expired.add(id);
      }
  };

  function streamFor(baton: string | null, file: string): [number, Stream] {
    if (baton === null) {
      const id = nextStream++;
      const stream = { db: new Database(file), seq: 0, usedAt: now() };
      stream.db.defaultSafeIntegers(true);
      streams.set(id, stream);
      return [id, stream];
    }
    const [idText, seqText] = baton.split('.');
    const id = Number(idText);
    if (expired.has(id)) throw new HranaError('The stream has expired due to inactivity', 'STREAM_EXPIRED');
    const stream = streams.get(id);
    if (!stream || Number(seqText) !== stream.seq)
      throw new HranaError('Received an invalid baton', 'BATON_INVALID');
    return [id, stream];
  }

  function execute(stream: Stream, request: ExecuteRequest): unknown {
    const sql = request.stmt.sql ?? '';
    refuseUnsupported(sql);
    let statement: Database.Statement;
    try {
      statement = stream.db.prepare(sql);
    } catch (error) {
      const failure = error as { message: string; code?: string };
      if (/more than one statement/i.test(failure.message))
        throw new HranaError('SQL string contains more than one statement', 'SQL_MANY_STATEMENTS');
      throw new HranaError(`SQLite error: ${failure.message}`, failure.code ?? 'SQLITE_ERROR');
    }
    const args = (request.stmt.args ?? []).map(fromHrana);
    try {
      if (statement.reader) {
        const columns = statement.columns();
        const rows = statement.raw(true).all(...args) as unknown[][];
        // A statement that returns rows can still write (INSERT … RETURNING): sqld reports its changes.
        const writes = !statement.readonly;
        const result = {
          cols: columns.map((c) => ({ name: c.name, decltype: c.type })),
          rows: rows.map((row) => row.map(toHrana)),
          affected_row_count: writes ? Number(stream.db.prepare('SELECT changes()').pluck().get()) : 0,
          last_insert_rowid: writes
            ? String(stream.db.prepare('SELECT last_insert_rowid()').pluck().get())
            : null,
        };
        if (JSON.stringify(result).length > maxResponseBytes)
          throw new HranaError('Response is too large', 'RESPONSE_TOO_LARGE');
        return result;
      }
      const info = statement.run(...args);
      return {
        cols: [],
        rows: [],
        affected_row_count: Number(info.changes),
        last_insert_rowid: String(info.lastInsertRowid),
      };
    } catch (error) {
      if (error instanceof HranaError) throw error;
      const failure = error as { message: string; code?: string };
      throw new HranaError(`SQLite error: ${failure.message}`, failure.code ?? 'SQLITE_ERROR');
    }
  }

  async function pipeline(body: string, file: string, signal: AbortSignal | null): Promise<Response> {
    const parsed = JSON.parse(body) as { baton?: string | null; requests: StreamRequest[] };
    expireIdle();
    let id: number;
    let stream: Stream;
    try {
      [id, stream] = streamFor(parsed.baton ?? null, file);
    } catch (error) {
      const failure = error as HranaError;
      return json({ message: failure.message, code: failure.code }, 400);
    }
    const results: unknown[] = [];
    let open = true;
    for (const request of parsed.requests) {
      if (request.type === 'close') {
        closeStream(id);
        open = false;
        results.push({ type: 'ok', response: { type: 'close' } });
        continue;
      }
      if (request.type !== 'execute') {
        results.push({
          type: 'error',
          error: { message: `Unsupported request ${request.type}`, code: 'PROTO' },
        });
        continue;
      }
      const sleep = SLEEP.exec((request as ExecuteRequest).stmt.sql ?? '');
      if (sleep) await abortableDelay(Number(sleep[1]), signal);
      try {
        results.push({
          type: 'ok',
          response: { type: 'execute', result: execute(stream, request as ExecuteRequest) },
        });
      } catch (error) {
        const failure = error as HranaError;
        results.push({ type: 'error', error: { message: failure.message, code: failure.code } });
      }
    }
    if (open) {
      stream.seq++;
      stream.usedAt = now();
    }
    return json({ baton: open ? `${id}.${stream.seq}` : null, base_url: options.baseUrl ?? null, results });
  }

  return {
    requests,
    async fetch(url, init) {
      const target = new URL(url);
      const headers = new Headers(init.headers);
      const body =
        typeof init.body === 'string'
          ? init.body
          : init.body
            ? new TextDecoder().decode(init.body as ArrayBuffer)
            : '';
      requests.push({ method: init.method ?? 'GET', url, headers: Object.fromEntries(headers), body });
      const signal = init.signal ?? null;
      if (signal?.aborted) throw signal.reason;
      if (options.offerProtobuf && target.pathname === '/v3-protobuf')
        return new Response('', { status: 200 });
      if (options.offerProtobuf && target.pathname === '/v3-protobuf/pipeline')
        return new Response('protobuf pipeline', { status: 500, headers: { 'content-type': 'text/plain' } });
      if (target.pathname === '/v3-protobuf' || target.pathname === '/v3')
        return new Response('', { status: 404 });
      if (target.pathname === '/v2') return new Response('', { status: 200 });
      if (token !== null && headers.get('authorization') !== `Bearer ${token}`)
        return new Response('Unauthorized: the token is not valid', {
          status: 401,
          headers: { 'content-type': 'text/plain' },
        });
      const namespace = namespaceOf(headers);
      if (namespace === null)
        return json({ message: 'Invalid namespace bytes', code: 'INVALID_NAMESPACE_BYTES' }, 400);
      const file = namespaces.get(namespace);
      if (file === undefined)
        return json(
          { message: `Namespace \`${namespace}\` doesn't exist`, code: 'NAMESPACE_DOESNT_EXIST' },
          404,
        );
      if (target.pathname !== '/v2/pipeline' || init.method !== 'POST')
        return new Response('', { status: 404 });
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      if (reply !== undefined) return reply;
      return pipeline(body, file, signal);
    },
    createNamespace,
    dropNamespace(name) {
      namespaces.delete(name);
    },
    replyNext(reply) {
      replies.push(reply);
    },
    expireStreams() {
      for (const id of [...streams.keys()]) {
        closeStream(id);
        expired.add(id);
      }
    },
    openStreams: () => streams.size,
    close() {
      for (const id of [...streams.keys()]) closeStream(id);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Waits `ms`, or rejects as fetch does when `signal` aborts first. */
function abortableDelay(ms: number, signal: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason as Error);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason as Error);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
