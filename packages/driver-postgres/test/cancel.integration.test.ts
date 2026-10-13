import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { postgresDescriptor } from '../src/descriptor';
import type { PostgresSession } from '../src/session';
import { connect, run, SERVERS, type Server } from './support';

describe.each(SERVERS)('cancel and timeouts on $label', (server: Server) => {
  let session: PostgresSession;
  beforeAll(async () => {
    session = await connect(server);
  });
  afterAll(async () => {
    await session.close();
  });

  it('cancels pg_sleep(30) within 1 s through an auxiliary session, and stays usable', async () => {
    const running = run(session, 'SELECT pg_sleep(30)').then(
      () => null,
      (error: unknown) => error,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const started = performance.now();
    let auxClosed = false;
    await postgresDescriptor.cancel(session, async () => {
      const aux = await connect(server);
      const close = aux.close.bind(aux);
      aux.close = async () => {
        auxClosed = true;
        await close();
      };
      return aux;
    });
    const error = await running;
    expect(performance.now() - started).toBeLessThan(1000);
    expect(error).toMatchObject({ code: 'CANCELLED', engineCode: '57014' });
    expect(auxClosed).toBe(true);
    expect((await run(session, 'SELECT 1')).rows).toEqual([[1]]);
  });

  it('cancels through the execute signal', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    const started = performance.now();
    await expect(run(session, 'SELECT pg_sleep(30)', { signal: controller.signal })).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(performance.now() - started).toBeLessThan(1300);
    expect((await run(session, 'SELECT 1')).rows).toEqual([[1]]);
  });

  it('maps statement_timeout to TIMEOUT', async () => {
    const timed = await connect(server, { statementTimeoutMs: 200 });
    try {
      await expect(run(timed, 'SELECT pg_sleep(5)')).rejects.toMatchObject({
        code: 'TIMEOUT',
        engineCode: '57014',
      });
      expect((await run(timed, 'SELECT 1')).rows).toEqual([[1]]);
    } finally {
      await timed.close();
    }
  });

  it('rejects a read-only write with READ_ONLY_VIOLATION', async () => {
    const readOnly = await connect(server, { readOnly: true });
    try {
      expect((await run(readOnly, 'SELECT 1')).rows).toEqual([[1]]);
      await expect(run(readOnly, 'CREATE TABLE suite_ro_probe (a int)')).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
        engineCode: '25006',
      });
    } finally {
      await readOnly.close();
    }
  });

  it('reports a syntax error position after emoji and multi-byte text', async () => {
    const sql = "SELECT '🦄 👩‍💻', 'é表'\nFROM WHERE x";
    const error: unknown = await run(session, sql).catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '42601',
      position: { line: 2, column: 6 },
    });
    const { offset } = (error as { position: { offset: number } }).position;
    expect(sql.slice(offset, offset + 5)).toBe('WHERE');
  });
});
