import type { CellValue, ObjectRef } from '@suite/contracts';
import {
  createFakeDialect,
  createFakeDriver,
  FAKE_DIALECT_PROFILE,
  fakeSql,
  type DriverDescriptor,
  type DriverSession,
} from '@suite/driver-api';
import { fromJsonRpcError } from '@suite/driver-api/protocol';
import { describe, expect, it } from 'vitest';

import { splitRows, type ServedEngine } from '../src';
import { ms, openSession, start, wireParams, type ScriptedHost } from './harness';

// The SDK's server (WP 5.1 §3.9) against a scripted host over a memory transport: the handshake, streaming with
// credits, cancellation, errors, introspection statements and the lifetime.

const MiB = 1024 * 1024;

/** Runs `sql` to the end, granting a credit for each batch (after `creditDelayMs`). */
async function run(
  host: ScriptedHost,
  sessionId: string,
  sql: string,
  executionId = 'x1',
  creditDelayMs = 0,
) {
  const rows: unknown[] = [];
  const stop = host.onNotification((note) => {
    if (note.method !== 'rows.batch' || note.params['executionId'] !== executionId) return;
    rows.push(...(note.params['rows'] as unknown[]));
    setTimeout(() => host.notify('rows.credit', { executionId, batches: 1 }), creditDelayMs);
  });
  const response = await host.send('session.execute', { sessionId, executionId, sql, batchSize: 100 });
  stop();
  return { response, rows };
}

describe('the handshake', () => {
  it('answers the served engines, and 1.0 to a host offering 1.0 or 1.3', async () => {
    for (const protocol of ['1.0', '1.3']) {
      const engines: ServedEngine[] = [
        { descriptor: createFakeDriver().descriptor, bulkTables: true },
        { descriptor: createFakeDriver({ engine: 'other' }).descriptor },
      ];
      const { host } = await start({ engines, handshake: false });
      await expect(host.call('initialize', { protocol, maxMessageBytes: 16 * MiB })).resolves.toEqual({
        protocol: '1.0',
        driver: { name: 'Test driver', version: '1.2.3' },
        engines: [
          { id: 'fake', bulkTables: true },
          { id: 'other', bulkTables: false },
        ],
      });
      host.close();
    }
  });

  it('refuses a host offering 2.0', async () => {
    const { host } = await start({ handshake: false });
    const response = await host.send('initialize', { protocol: '2.0', maxMessageBytes: 16 * MiB });
    expect(response.error?.code).toBe(-32602);
    expect(response.error?.message).toContain('2.0');
  });

  it('refuses every other request before `initialized`, and a second initialize', async () => {
    const { host } = await start({ handshake: false });
    const early = await host.send('session.open', { engine: 'fake', params: wireParams() });
    expect(early.error).toMatchObject({ code: -32000, data: { code: 'INVALID_INPUT' } });
    await host.call('initialize', { protocol: '1.0', maxMessageBytes: 16 * MiB });
    const between = await host.send('session.open', { engine: 'fake', params: wireParams() });
    expect(between.error).toMatchObject({ code: -32000 });
    host.notify('initialized', {});
    await expect(openSession(host)).resolves.toBe('s1');
    const again = await host.send('initialize', { protocol: '1.0', maxMessageBytes: 16 * MiB });
    expect(again.error).toMatchObject({ code: -32000 });
  });
});

describe('messages', () => {
  it('answers an unknown method -32601 and bad params -32602, and ignores what is not a message', async () => {
    const { host } = await start();
    expect((await host.send('session.teleport', {})).error).toMatchObject({ code: -32601 });
    expect((await host.send('constructor', {})).error).toMatchObject({ code: -32601 });
    expect((await host.send('session.open', { engine: 'fake' })).error).toMatchObject({ code: -32602 });
    host.raw(42);
    host.raw({ jsonrpc: '1.0', id: 1, method: 'shutdown', params: {} });
    host.raw({ jsonrpc: '2.0', id: 9, result: {} });
    host.raw({ jsonrpc: '2.0', method: 'rows.credit', params: { executionId: 'x404', batches: 1 } });
    host.raw({ jsonrpc: '2.0', method: 'no.such.notification', params: {} });
    await expect(openSession(host)).resolves.toBe('s1');
  });

  it('opens a session with only what protocol 1.0 carries', async () => {
    const fake = createFakeDriver();
    const { host } = await start({
      engines: [{ descriptor: fake.descriptor, profileFor: () => FAKE_DIALECT_PROFILE }],
    });
    const opened = (await host.send('session.open', { engine: 'fake', params: wireParams() }))
      .result as Record<string, Record<string, unknown>>;
    expect(opened['server']).toEqual({ version: 'Fake 1.0', versionNumber: 10000, flavor: null });
    expect(opened['capabilities']).not.toHaveProperty('security');
    expect(opened['capabilities']?.['features']).not.toContain('killProcess');
    expect(opened['capabilities']?.['features']).not.toContain('securityDdl');
    expect(opened['profile']).toEqual(FAKE_DIALECT_PROFILE);
    // And the core's schema takes it.
    await expect(host.call('session.open', { engine: 'fake', params: wireParams() })).resolves.toBeDefined();
    const plain = await start();
    const bare = (await plain.host.send('session.open', { engine: 'fake', params: wireParams() })).result;
    expect(bare).not.toHaveProperty('profile');
  });

  it('answers a session.open for an engine it does not serve NOT_FOUND', async () => {
    const { host } = await start();
    const response = await host.send('session.open', { engine: 'nope', params: wireParams() });
    expect(response.error).toMatchObject({ code: -32000, data: { code: 'NOT_FOUND' } });
  });
});

describe('streaming', () => {
  it('never sends a batch without a credit', async () => {
    const { host } = await start();
    const sessionId = await openSession(host);
    await host.call('session.execute', {
      sessionId,
      executionId: 'x1',
      sql: fakeSql.generate({ schema: 'public', name: 'big' }, 10_000),
      batchSize: 100,
    });
    const ref: ObjectRef = { connectionId: '', database: null, schema: 'public', name: 'big', kind: 'table' };
    const select = createFakeDialect().select({
      ref,
      columns: null,
      filters: null,
      sort: [],
      limit: 10_000,
      offset: 0,
    });
    let unacknowledged = 0;
    let most = 0;
    let rows = 0;
    host.onNotification((note) => {
      if (note.method !== 'rows.batch') return;
      unacknowledged += 1;
      most = Math.max(most, unacknowledged);
      rows += (note.params['rows'] as unknown[]).length;
      setTimeout(() => {
        unacknowledged -= 1;
        host.notify('rows.credit', { executionId: 'x2', batches: 1 });
      }, 2);
    });
    const answer = await host.call('session.execute', {
      sessionId,
      executionId: 'x2',
      sql: select,
      batchSize: 100,
    });
    expect(answer).toMatchObject({ result: { returnedRows: true } });
    expect(rows).toBe(10_000);
    expect(host.notifications('rows.batch')).toHaveLength(100);
    expect(most).toBeLessThanOrEqual(2);
    // Columns come first, and the answer after the last batch.
    const order = host.received.map((m) => ('method' in m ? m.method : 'answer'));
    expect(order.indexOf('rows.columns')).toBeLessThan(order.indexOf('rows.batch'));
    expect(order.lastIndexOf('answer')).toBeGreaterThan(order.lastIndexOf('rows.batch'));
  });

  it('splits rows into chunks of at most 4 MiB of JSON, a larger row alone', () => {
    const row = (bytes: number): CellValue[] => ['x'.repeat(bytes - 4)]; // ["…"] is 4 bytes more
    const chunks = splitRows([row(MiB), row(MiB), row(MiB), row(MiB), row(MiB), row(MiB)]);
    expect(chunks.map((c) => c.length)).toEqual([3, 3]);
    for (const chunk of chunks) expect(Buffer.byteLength(JSON.stringify(chunk))).toBeLessThanOrEqual(4 * MiB);
    expect(splitRows([row(5 * MiB), row(10)]).map((c) => c.length)).toEqual([1, 1]);
    expect(splitRows([])).toEqual([]);
    expect(() => splitRows([row(2 * MiB)], 4 * MiB, MiB)).toThrow(
      expect.objectContaining({ code: 'QUERY_ERROR' }),
    );
  });

  it('sends a 6 MiB batch as two messages', async () => {
    const fake = createFakeDriver();
    const rows: CellValue[][] = Array.from({ length: 6 }, (_, i) => [i, 'y'.repeat(MiB)]);
    const big = (session: DriverSession): DriverSession => ({
      server: session.server,
      backendId: session.backendId,
      introspector: session.introspector,
      async execute(_sql, opts) {
        opts.onColumns([
          { name: 'id', typeName: 'integer', kind: 'number', nullable: false, source: null },
          { name: 'body', typeName: 'text', kind: 'text', nullable: true, source: null },
        ]);
        await opts.onRows(rows);
        return { returnedRows: true, rowsAffected: null, command: 'SELECT', lastInsertId: null };
      },
      transactionState: () => 'idle',
      currentDatabase: () => session.currentDatabase(),
      currentSchema: () => session.currentSchema(),
      isAlive: () => true,
      close: () => session.close(),
    });
    const descriptor = {
      ...fake.descriptor,
      connect: async (...args: Parameters<typeof fake.descriptor.connect>) =>
        big(await fake.descriptor.connect(...args)),
    };
    const { host } = await start({ engines: [{ descriptor }] });
    const sessionId = await openSession(host);
    const { response, rows: received } = await run(host, sessionId, 'SELECT big');
    expect(response.error).toBeUndefined();
    expect(host.notifications('rows.batch')).toHaveLength(2);
    expect(received).toEqual(rows);
  });
});

describe('cancellation and errors', () => {
  it('cancels a fake_sleep(30), and execute answers CANCELLED', async () => {
    const { host } = await start();
    const sessionId = await openSession(host);
    const started = performance.now();
    const running = run(host, sessionId, fakeSql.sleep(30));
    await ms(20);
    await expect(host.call('session.cancel', { sessionId })).resolves.toEqual({});
    const { response } = await running;
    expect(fromJsonRpcError(response.error)).toMatchObject({ code: 'CANCELLED' });
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('maps a thrown SuiteError to -32000 with data.code', async () => {
    const { host, fake } = await start();
    const sessionId = await openSession(host);
    fake.server.failures.execute = () => ({
      code: 'QUERY_ERROR',
      message: 'boom',
      engineCode: 'XX000',
      retryable: false,
    });
    const { response } = await run(host, sessionId, 'SELECT 1');
    expect(response.error).toEqual({
      code: -32000,
      message: 'boom',
      data: { code: 'QUERY_ERROR', engineCode: 'XX000', retryable: false },
    });
  });

  it('answers a call for an unknown session with an error, never a crash', async () => {
    const { host } = await start();
    for (const [method, params] of [
      ['session.execute', { sessionId: 'nope', executionId: 'x1', sql: 'SELECT 1', batchSize: 10 }],
      ['session.cancel', { sessionId: 'nope' }],
      ['session.close', { sessionId: 'nope' }],
      ['introspect.databases', { sessionId: 'nope' }],
      ['admin.processList', { sessionId: 'nope' }],
    ] as const) {
      const response = await host.send(method, params);
      expect(response.error).toMatchObject({ code: -32000, data: { code: 'NOT_FOUND' } });
    }
    await expect(openSession(host)).resolves.toBe('s1');
  });

  it('answers -32601 for a method the session or descriptor lacks', async () => {
    const fake = createFakeDriver();
    const descriptor: DriverDescriptor = { ...fake.descriptor };
    delete descriptor.processList;
    const { host } = await start({ engines: [{ descriptor }] });
    const sessionId = await openSession(host);
    expect((await host.send('admin.processList', { sessionId })).error).toMatchObject({ code: -32601 });
    expect((await host.send('session.useDatabase', { sessionId, name: 'x' })).error).toMatchObject({
      code: -32601,
    });
    const scope = { database: null, schema: 'public' };
    // bulkTables wasn't declared, so introspect.tables isn't there either.
    expect((await host.send('introspect.tables', { sessionId, scope })).error).toMatchObject({
      code: -32601,
    });
  });
});

describe('introspection, administration and builders', () => {
  it('sends introspect.statement with the request id before the answer', async () => {
    const { host } = await start();
    const sessionId = await openSession(host);
    const response = await host.send('introspect.schemas', { sessionId, database: null });
    expect(response.result).toEqual([{ name: 'public', isSystem: false }]);
    const at = host.received.indexOf(response);
    const statements = host.notifications('introspect.statement');
    expect(statements).toHaveLength(1);
    expect(statements[0]?.params).toMatchObject({
      requestId: response.id,
      statement: { sql: "SELECT fake_introspect('schemas')", status: 'ok' },
    });
    expect(host.received.indexOf(statements[0]!)).toBeLessThan(at);
    await expect(
      host.call('admin.explainPlan', { sessionId, sql: 'SELECT 1', analyze: false }),
    ).resolves.toBeDefined();
    await expect(
      host.call('introspect.tables', { sessionId, scope: { database: null, schema: 'public' } }),
    ).resolves.toEqual([]);
  });

  it('builds with the engine dialect', async () => {
    const { host } = await start();
    const ref: ObjectRef = { connectionId: '', database: null, schema: 'public', name: 't', kind: 'table' };
    const query = { ref, columns: null, filters: null, sort: [], limit: 10, offset: 0 };
    const built = await host.call('dialect.select', { engine: 'fake', server: null, query });
    expect(built).toEqual({ sql: createFakeDialect().select(query) });
    const unknown = await host.send('dialect.count', {
      engine: 'nope',
      server: null,
      query: { ref, filters: null },
    });
    expect(unknown.error).toMatchObject({ data: { code: 'NOT_FOUND' } });
  });
});

describe('the lifetime', () => {
  it('closes every session on shutdown and stops on exit', async () => {
    const { host, fake, closed } = await start();
    await openSession(host);
    await openSession(host);
    expect(fake.server.openSessions()).toBe(2);
    await expect(host.call('shutdown', {})).resolves.toEqual({});
    expect(fake.server.openSessions()).toBe(0);
    expect((await host.send('session.open', { engine: 'fake', params: wireParams() })).error).toBeDefined();
    host.notify('exit', {});
    await expect(closed).resolves.toBeUndefined();
  });

  it('stops, closing its sessions, when the host side ends', async () => {
    const { host, fake, closed } = await start();
    const sessionId = await openSession(host);
    const running = run(host, sessionId, fakeSql.sleep(30));
    await ms(10);
    host.close();
    await closed;
    expect(fake.server.openSessions()).toBe(0);
    void running;
  });

  it('a thrown non-SuiteError leaves the driver as an internal error with no text', async () => {
    const fake = createFakeDriver();
    const descriptor = {
      ...fake.descriptor,
      connect: () => Promise.reject(new Error('/home/me/secret/path')),
    };
    const { host } = await start({ engines: [{ descriptor }] });
    const response = await host.send('session.open', { engine: 'fake', params: wireParams() });
    expect(response.error).toEqual({ code: -32603, message: 'Internal error' });
  });

  it('answers a result JSON cannot encode as an internal error', async () => {
    const fake = createFakeDriver();
    const descriptor: DriverDescriptor = {
      ...fake.descriptor,
      createDialect: () => ({ ...createFakeDialect(), select: () => 10n as unknown as string }),
    };
    const { host } = await start({ engines: [{ descriptor }] });
    const ref: ObjectRef = { connectionId: '', database: null, schema: 'public', name: 't', kind: 'table' };
    const query = { ref, columns: null, filters: null, sort: [], limit: 1, offset: 0 };
    const response = await host.send('dialect.select', { engine: 'fake', server: null, query });
    expect(response.error).toEqual({ code: -32603, message: 'Internal error' });
  });
});
