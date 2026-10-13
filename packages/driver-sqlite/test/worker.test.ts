import { suiteError } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { WorkerClient } from '../src/worker/client';
import type { OpenOptions } from '../src/worker/protocol';

// The worker and its message protocol (WP 1.3 item 2): one thread per session, one better-sqlite3 database each.

const memory: OpenOptions = {
  file: ':memory:',
  readOnly: false,
  create: false,
  foreignKeys: true,
  busyTimeoutMs: 5000,
};

const clients: WorkerClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.terminate(suiteError('CANCELLED', 'test over'));
});

async function start(options: OpenOptions = memory): Promise<WorkerClient> {
  const client = await WorkerClient.start(options, new AbortController().signal);
  clients.push(client);
  return client;
}

describe('WorkerClient', () => {
  it('starts a worker thread that reports the SQLite version', async () => {
    const client = await start();
    expect(client.version).toMatch(/^3\.\d+\.\d+/);
    expect(client.threadId).toBeGreaterThan(0);
    expect(client.running).toBe(true);
  });

  it('gives every client its own thread', async () => {
    const [a, b] = await Promise.all([start(), start()]);
    expect(a.threadId).not.toBe(b.threadId);
  });

  it('runs catalog queries with parameters and returns plain rows', async () => {
    const client = await start();
    const rows = await client.query('SELECT ? AS a, ? AS b, 40 + 2 AS c', ['x', null]);
    expect(rows).toEqual([{ a: 'x', b: null, c: 42 }]);
  });

  it('serialises requests in the order they were made', async () => {
    const client = await start();
    const results = await Promise.all([1, 2, 3].map((n) => client.query(`SELECT ${n} AS n`)));
    expect(results.map((rows) => rows[0]?.n)).toEqual([1, 2, 3]);
  });

  it('rejects a failing query with the SQLite error code and keeps working', async () => {
    const client = await start();
    await expect(client.query('SELEC 1')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: 'SQLITE_ERROR',
    });
    expect(await client.query('SELECT 1 AS one')).toEqual([{ one: 1 }]);
  });

  it('closes the database and ends the thread on close', async () => {
    const client = await start();
    await client.close();
    expect(client.running).toBe(false);
    await expect(client.query('SELECT 1')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('rejects requests in flight with the reason given to terminate, without waiting for the thread', async () => {
    const client = await start();
    const pending = client.query(
      'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 20000000) SELECT count(*) AS n FROM c',
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = performance.now();
    client.terminate(suiteError('CANCELLED', 'stopped'));
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(performance.now() - started).toBeLessThan(100);
    expect(client.running).toBe(false);
    await expect(client.query('SELECT 1')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('ends the thread after terminate', async () => {
    const client = await start();
    await client.query('SELECT 1');
    expect(client.running).toBe(true);
    client.terminate(suiteError('CANCELLED', 'stopped'));
    await client.exited;
  });

  it('fails to start when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(WorkerClient.start(memory, controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});
