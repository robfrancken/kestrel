import type { CellValue, ColumnMeta } from '@suite/contracts';
import type { DriverSession, ExecuteOptions } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { params, scriptedDriver } from './scripted';

// Row streaming over protocol 1.0 (WP 5.1 PR 2, plan §3.3.5, review focus 1, acceptance 3): two credits at the start
// and one after each awaited `onRows`, so the host never holds more than two batches. A batch before its columns,
// with no credit, or after the result is a violation; a batch for an execution the host cancelled is dropped.

const COLUMNS: ColumnMeta[] = [{ name: 'n', typeName: 'int', kind: 'number', nullable: true, source: null }];

interface Run {
  executionId: string;
  answer(result?: unknown): void;
  fail(error: unknown): void;
}

/** A session on a scripted driver whose `session.execute` the test answers. */
async function streaming() {
  const driver = scriptedDriver();
  const runs: Run[] = [];
  driver.on(
    'session.execute',
    (p) =>
      new Promise((resolve, reject) => {
        runs.push({
          executionId: p['executionId'] as string,
          answer: (result) =>
            resolve(
              result ?? {
                result: { returnedRows: true, rowsAffected: null, command: 'SELECT', lastInsertId: null },
                transaction: 'idle',
              },
            ),
          fail: reject,
        });
      }),
  );
  const session = await driver.descriptor().connect(params(), new AbortController().signal);
  return { driver, session, runs };
}

const until = async (check: () => boolean, ms = 2000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
};

function execute(session: DriverSession, overrides: Partial<ExecuteOptions> = {}) {
  const rows: CellValue[][][] = [];
  const opts: ExecuteOptions = {
    signal: new AbortController().signal,
    batchSize: 10,
    onColumns: () => undefined,
    onRows: (batch) => {
      rows.push(batch);
      return Promise.resolve();
    },
    ...overrides,
  };
  const done = session.execute('SELECT n FROM t', opts);
  done.catch(() => undefined);
  return { done, rows };
}

const credits = (driver: ReturnType<typeof scriptedDriver>, executionId: string) =>
  driver.received.filter((m) => m.method === 'rows.credit' && m.params['executionId'] === executionId).length;

describe('streaming', () => {
  it('awaits onRows before each credit, and holds at most 2 batches while onRows is slow', async () => {
    const { driver, session, runs } = await streaming();
    let release: () => void = () => undefined;
    let held = 0;
    let maxHeld = 0;
    const { done } = execute(session, {
      onRows: () => {
        held++;
        maxHeld = Math.max(maxHeld, held);
        return new Promise<void>((resolve) => {
          release = () => {
            held--;
            resolve();
          };
        });
      },
    });
    await until(() => runs.length === 1);
    const { executionId } = runs[0]!;
    driver.notify('rows.columns', { executionId, columns: COLUMNS });
    driver.notify('rows.batch', { executionId, rows: [[1]] });
    driver.notify('rows.batch', { executionId, rows: [[2]] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(credits(driver, executionId)).toBe(0);
    release();
    await until(() => credits(driver, executionId) === 1);
    release();
    await until(() => credits(driver, executionId) === 2);
    runs[0]!.answer();
    await expect(done).resolves.toMatchObject({ returnedRows: true, command: 'SELECT' });
    expect(maxHeld).toBe(1);
    expect(driver.host.violations).toEqual([]);
  });

  it.each([
    [
      'a batch before its columns',
      (id: string, d: ReturnType<typeof scriptedDriver>) => {
        d.notify('rows.batch', { executionId: id, rows: [[1]] });
      },
      /before its columns/,
    ],
    [
      'a batch with no credit',
      (id: string, d: ReturnType<typeof scriptedDriver>) => {
        d.notify('rows.columns', { executionId: id, columns: COLUMNS });
        for (const n of [1, 2, 3]) d.notify('rows.batch', { executionId: id, rows: [[n]] });
      },
      /without a credit/,
    ],
    [
      'a row with the wrong cell count',
      (id: string, d: ReturnType<typeof scriptedDriver>) => {
        d.notify('rows.columns', { executionId: id, columns: COLUMNS });
        d.notify('rows.batch', { executionId: id, rows: [[1, 2]] });
      },
      /don’t match its columns/,
    ],
    [
      'a large cell',
      (id: string, d: ReturnType<typeof scriptedDriver>) => {
        d.notify('rows.columns', { executionId: id, columns: COLUMNS });
        d.notify('rows.batch', {
          executionId: id,
          rows: [[{ $t: 'large', kind: 'text', size: 9, preview: 'x' }]],
        });
      },
      /don’t match its columns/,
    ],
    [
      'more rows than the batch size',
      (id: string, d: ReturnType<typeof scriptedDriver>) => {
        d.notify('rows.columns', { executionId: id, columns: COLUMNS });
        d.notify('rows.batch', { executionId: id, rows: Array.from({ length: 11 }, (_, n) => [n]) });
      },
      /more rows than the batch size/,
    ],
    [
      'columns twice',
      (id: string, d: ReturnType<typeof scriptedDriver>) => {
        d.notify('rows.columns', { executionId: id, columns: COLUMNS });
        d.notify('rows.columns', { executionId: id, columns: COLUMNS });
      },
      /twice/,
    ],
    [
      'a batch for an execution never started',
      (_id: string, d: ReturnType<typeof scriptedDriver>) => {
        d.notify('rows.batch', { executionId: 'x999', rows: [] });
      },
      /isn’t running/,
    ],
  ])('%s is a violation', async (_name, act, reason) => {
    const { driver, session, runs } = await streaming();
    const { done } = execute(session);
    await until(() => runs.length === 1);
    act(runs[0]!.executionId, driver);
    await expect(done).rejects.toMatchObject({ code: 'CONNECTION_LOST', data: { reason: 'protocol' } });
    expect(driver.host.violations).toHaveLength(1);
    expect(driver.host.violations[0]).toMatch(reason);
    expect(session.isAlive()).toBe(false);
  });

  it('a batch after the result is a violation', async () => {
    const { driver, session, runs } = await streaming();
    const { done } = execute(session);
    await until(() => runs.length === 1);
    const { executionId } = runs[0]!;
    driver.notify('rows.columns', { executionId, columns: COLUMNS });
    runs[0]!.answer();
    await done;
    driver.notify('rows.batch', { executionId, rows: [[1]] });
    await until(() => driver.host.violations.length === 1);
    expect(driver.host.violations[0]).toMatch(/isn’t running/);
  });

  // Review of #480, item 4.
  it('batches for a cancelled execution still spend its credits: one beyond them is a violation', async () => {
    const { driver, session, runs } = await streaming();
    const controller = new AbortController();
    const { done } = execute(session, { signal: controller.signal });
    await until(() => runs.length === 1);
    const { executionId } = runs[0]!;
    controller.abort();
    await until(() => driver.received.some((m) => m.method === 'session.cancel'));
    for (const n of [1, 2]) driver.notify('rows.batch', { executionId, rows: [[n]] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(driver.host.violations).toEqual([]);
    driver.notify('rows.batch', { executionId, rows: [[3]] });
    await until(() => driver.host.violations.length === 1);
    expect(driver.host.violations[0]).toMatch(/without a credit/);
    await expect(done).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('a batch for a cancelled execution is dropped, and the cancel is sent', async () => {
    const { driver, session, runs } = await streaming();
    const controller = new AbortController();
    const { done, rows } = execute(session, { signal: controller.signal });
    await until(() => runs.length === 1);
    const { executionId } = runs[0]!;
    driver.notify('rows.columns', { executionId, columns: COLUMNS });
    controller.abort();
    await until(() => driver.received.some((m) => m.method === 'session.cancel'));
    driver.notify('rows.batch', { executionId, rows: [[1]] });
    runs[0]!.fail(Object.assign(new Error('x'), {}));
    await expect(done).rejects.toBeDefined();
    driver.notify('rows.batch', { executionId, rows: [[2]] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(rows).toEqual([]);
    expect(driver.host.violations).toEqual([]);
    expect(session.isAlive()).toBe(true);
  });
});
