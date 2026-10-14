import type { ObjectRef } from '@suite/contracts';
import { fakeSql } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { createTableService } from '../../src/runtime/table';
import type { ResultStore } from '../../src/services';
import { windowA } from '../runtime/fakes';
import { setupData } from '../schema/setup';

// A table.page cancelled after its statement finished (database 1.x §3.4, WP 10.1): the client never learns the
// result's id, so the core closes it instead of keeping it until the window closes. Debounced foreign-key searches
// abort often, which made this leak common.

const items: ObjectRef = {
  connectionId: 'conn-1',
  database: null,
  schema: 'public',
  name: 'items',
  kind: 'table',
};

/** The runtime's result store, counting the results that are open. */
function counted(store: ResultStore): { store: ResultStore; open: Set<string> } {
  const open = new Set<string>();
  const wrapped = new Proxy(store, {
    get(target, key, receiver) {
      if (key === 'create')
        return (meta: Parameters<ResultStore['create']>[0]) => {
          const writer = target.create(meta);
          open.add(writer.id);
          return writer;
        };
      if (key === 'close')
        return (ids: string[]) => {
          for (const id of ids) open.delete(id);
          target.close(ids);
        };
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { store: wrapped, open };
}

async function setup() {
  const data = await setupData();
  await data.behindTheBack(fakeSql.generate({ schema: 'public', name: 'items' }, 20));
  const { store, open } = counted(data.runtime.results);
  const controller = new AbortController();
  // The statement has finished once the page reads the table's key: abort right then.
  const schema = new Proxy(data.internals.schema, {
    get(target, key, receiver) {
      if (key === 'table')
        return (ref: ObjectRef) => {
          controller.abort();
          return target.table(ref);
        };
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  const table = createTableService({
    connections: data.internals.connections,
    results: store,
    safety: data.runtime.safety,
    schema,
  });
  return { table, open, controller };
}

const params = { ref: items, filters: null, sort: [], offset: 0, limit: 50 };

describe('table.page cancelled after its statement', () => {
  it('rejects CANCELLED and leaves no result open', async () => {
    const { table, open, controller } = await setup();
    await expect(table.page(params, windowA, controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(open.size).toBe(0);
  });

  it('keeps the result of a page that wasn’t cancelled', async () => {
    const { table, open } = await setup();
    const page = await table.page(params, windowA, new AbortController().signal);
    expect([...open]).toEqual([page.result.resultId]);
  });
});
