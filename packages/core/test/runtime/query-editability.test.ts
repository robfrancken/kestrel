import type { EventPayload, ObjectRef, ResultInfo } from '@suite/contracts';
import { createFakeDialect, fakeSql } from '@suite/driver-api';
import { describe, expect, it, vi } from 'vitest';

import { runtimeInternals } from '../../src/runtime/internals';
import { setupQuery } from '../query/setup';

// The query runner reports a result's editability when it opens (WP 3.1): query.resultOpened carries `editable` and
// `notEditableReason`, results.info keeps them, and results.view results inherit them.

const dialect = createFakeDialect('fake');
const items: ObjectRef = {
  connectionId: 'conn-1',
  database: 'postgres',
  schema: 'public',
  name: 'items',
  kind: 'table',
};
const select = (columns: string[] | null, ref: ObjectRef = items) =>
  dialect.select({ ref, columns, filters: null, sort: [], limit: 1000, offset: 0 });

async function seeded(options: Parameters<typeof setupQuery>[0] = {}) {
  const setup = await setupQuery(options);
  const internals = runtimeInternals(setup.runtime);
  const tab = await internals.connections.session('conn-1', 'tab:seed');
  for (const sql of [fakeSql.generate({ schema: 'public', name: 'items' }, 30)])
    await tab.execute(sql, {
      origin: 'editor',
      signal: new AbortController().signal,
      batchSize: 100,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
  return { ...setup, internals };
}

function readOnly(store: Awaited<ReturnType<typeof setupQuery>>['store']): void {
  const config = store.connections.get('conn-1');
  if (!config) throw new Error('no connection');
  store.connections.save({ ...config, safeMode: 'readOnly' });
}

const opened = (run: { events: { event: string; payload: Record<string, unknown> }[] }): ResultInfo[] =>
  run.events
    .filter((e) => e.event === 'query.resultOpened')
    .map((e) => (e.payload as EventPayload<'query.resultOpened'>).result);

describe('query.resultOpened: editability', () => {
  it('marks a single-table result with its key editable, with keyColumns as result names', async () => {
    const setup = await seeded();
    const run = await setup.runToEnd(select(['label', 'id']));
    const [result] = opened(run);
    expect(result).toMatchObject({
      editable: {
        table: { connectionId: 'conn-1', schema: 'public', name: 'items', kind: 'table' },
        keyColumns: ['id'],
      },
      notEditableReason: null,
    });
    expect(setup.runtime.results.info(result?.resultId ?? '')).toMatchObject({
      editable: { keyColumns: ['id'] },
      notEditableReason: null,
    });
  });

  it('reports noKeyColumns when the key is not selected', async () => {
    const setup = await seeded();
    const [result] = opened(await setup.runToEnd(select(['label'])));
    expect(result).toMatchObject({ editable: null, notEditableReason: 'noKeyColumns' });
    expect(setup.runtime.results.info(result?.resultId ?? '').notEditableReason).toBe('noKeyColumns');
  });

  it('reports unknownSource for an expression-only select', async () => {
    const setup = await seeded();
    const [result] = opened(await setup.runToEnd('SELECT 1 AS a'));
    expect(result).toMatchObject({ editable: null, notEditableReason: 'unknownSource' });
  });

  it('reports readOnly on a read-only connection, without looking up the key', async () => {
    const setup = await seeded();
    readOnly(setup.store);
    const table = vi.spyOn(setup.internals.schema, 'table');
    const [result] = opened(await setup.runToEnd(select(['label', 'id'])));
    expect(result).toMatchObject({ editable: null, notEditableReason: 'readOnly' });
    expect(table).not.toHaveBeenCalled();
  });

  it('reads the level when the result opens: a change to readOnly before the run applies', async () => {
    const setup = await seeded();
    readOnly(setup.store);
    const [result] = opened(await setup.runToEnd(select(['id'])));
    expect(result?.notEditableReason).toBe('readOnly');
  });

  it('looks up a table key once per run', async () => {
    const setup = await seeded();
    const table = vi.spyOn(setup.internals.schema, 'table');
    const run = await setup.runToEnd(`${select(['id'])}\n;\n${select(['label', 'id'])}`);
    expect(opened(run).map((r) => r.notEditableReason)).toEqual([null, null]);
    expect(table).toHaveBeenCalledTimes(1);
  });

  it('opens the result as not editable when the key lookup takes too long', async () => {
    const setupSlow = await seeded({ runner: { keyLookupTimeoutMs: 30 } });
    vi.spyOn(setupSlow.internals.schema, 'table').mockImplementation(() => new Promise(() => undefined));
    const run = await setupSlow.runToEnd(select(['id']));
    const [result] = opened(run);
    expect(result).toMatchObject({ editable: null, notEditableReason: 'unknownSource' });
    // Every row still arrives, after the result opened.
    expect(run.finished[0]).toMatchObject({ status: 'ok' });
    expect(setupSlow.runtime.results.info(result?.resultId ?? '').rowCount).toBe(30);
  });

  it('reports the row count that arrived during the key lookup once the result opens', async () => {
    const setup = await seeded({ runner: { keyLookupTimeoutMs: 30 } });
    vi.spyOn(setup.internals.schema, 'table').mockImplementation(() => new Promise(() => undefined));
    const run = await setup.runToEnd(select(['id']));
    const progress = run.events
      .filter((e) => e.event === 'query.resultProgress')
      .map((e) => (e.payload as EventPayload<'query.resultProgress'>).rowCount);
    expect(progress.at(-1)).toBe(30);
  });

  it('still opens and finishes the statement when deciding editability throws', async () => {
    const setup = await seeded();
    vi.spyOn(setup.runtime.safety, 'effectiveLevel').mockImplementation(() => {
      throw new Error('boom');
    });
    const run = await setup.runToEnd(select(['id']));
    expect(opened(run)[0]).toMatchObject({ editable: null, notEditableReason: 'unknownSource' });
    expect(run.finished[0]).toMatchObject({ status: 'ok' });
  });

  it('sends resultOpened before any progress and before statementFinished', async () => {
    const setup = await seeded();
    const run = await setup.runToEnd(select(['id']));
    const names = run.events.map((e) => e.event);
    const open = names.indexOf('query.resultOpened');
    expect(open).toBeGreaterThan(-1);
    expect(names.slice(0, open)).not.toContain('query.resultProgress');
    expect(names.indexOf('query.statementFinished')).toBeGreaterThan(open);
  });
});

describe('results.view: editability', () => {
  it('inherits the source result’s editability', async () => {
    const setup = await seeded();
    const [result] = opened(await setup.runToEnd(select(['label', 'id'])));
    const view = await setup.runtime.results.view(
      result?.resultId ?? '',
      [{ column: 'id', direction: 'desc' }],
      null,
    );
    expect(view).toMatchObject({ editable: { keyColumns: ['id'] }, notEditableReason: null });
    const [plain] = opened(await setup.runToEnd('SELECT 1 AS a'));
    const plainView = await setup.runtime.results.view(plain?.resultId ?? '', [], null);
    expect(plainView).toMatchObject({ editable: null, notEditableReason: 'unknownSource' });
  });
});
