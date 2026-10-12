import type { CompletionSchema } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '../../../../../shell/__tests__/harness';
import { createSchemaCache } from '../composables/schema-provider';
import { mountQuery, newTab, until } from './helpers';

// WP 2.3 item 10: the editor's schema provider — schema.completion for the session's database and schema, cached per
// connection and scope, invalidated on schema.invalidated, and columns() through schema.table.

const COMPLETION: CompletionSchema = {
  defaultSchema: 'public',
  schemas: ['public'],
  tables: [{ schema: 'public', name: 'orders', kind: 'table', columns: null }],
  functions: [],
  truncated: false,
};

type Invalidated = { connectionId: string; database: string | null; schema: string | null; ref: null };

function fakeCore() {
  const listeners: ((event: Invalidated) => void)[] = [];
  const completion = vi.fn(() => Promise.resolve(COMPLETION));
  const table = vi.fn(() =>
    Promise.resolve({
      columns: [
        { name: 'id', dataType: 'integer' },
        { name: 'total', dataType: 'numeric(10,2)' },
      ],
    }),
  );
  const core = {
    schema: { completion, table },
    on: (_event: string, listener: (event: Invalidated) => void) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
  } as unknown as CoreClient;
  return { core, completion, table, emit: (event: Invalidated) => listeners.forEach((l) => l(event)) };
}

describe('schema provider', () => {
  it('loads schema.completion for the scope once, shared by tabs on the same scope', async () => {
    const { core, completion } = fakeCore();
    const cache = createSchemaCache(core);
    const scope = { database: 'shop', schema: 'public' };
    const a = cache.provider('c1', () => scope);
    const b = cache.provider('c1', () => scope);
    expect(await a.load()).toEqual(COMPLETION);
    await b.load();
    expect(completion).toHaveBeenCalledOnce();
    expect(completion).toHaveBeenCalledWith({ connectionId: 'c1', database: 'shop', schema: 'public' });

    // Another scope or connection is cached separately.
    await cache.provider('c1', () => ({ database: 'shop', schema: 'analytics' })).load();
    await cache.provider('c2', () => scope).load();
    expect(completion).toHaveBeenCalledTimes(3);
  });

  it('follows the scope as the session changes database', async () => {
    const { core, completion } = fakeCore();
    const cache = createSchemaCache(core);
    let scope = { database: 'shop', schema: 'public' };
    const provider = cache.provider('c1', () => scope);
    await provider.load();
    scope = { database: 'postgres', schema: 'public' };
    await provider.load();
    expect(completion).toHaveBeenLastCalledWith({
      connectionId: 'c1',
      database: 'postgres',
      schema: 'public',
    });
  });

  it('drops the cache on schema.invalidated for that connection and scope', async () => {
    const { core, completion, emit } = fakeCore();
    const cache = createSchemaCache(core);
    const provider = cache.provider('c1', () => ({ database: 'shop', schema: 'public' }));
    await provider.load();
    emit({ connectionId: 'c2', database: null, schema: null, ref: null });
    emit({ connectionId: 'c1', database: 'other', schema: null, ref: null });
    await provider.load();
    expect(completion).toHaveBeenCalledOnce();
    emit({ connectionId: 'c1', database: 'shop', schema: null, ref: null });
    await provider.load();
    expect(completion).toHaveBeenCalledTimes(2);
  });

  it('loads columns through schema.table', async () => {
    const { core, table } = fakeCore();
    const cache = createSchemaCache(core);
    const provider = cache.provider('c1', () => ({ database: 'shop', schema: 'public' }));
    expect(await provider.columns('public', 'orders')).toEqual([
      { name: 'id', dataType: 'integer' },
      { name: 'total', dataType: 'numeric(10,2)' },
    ]);
    expect(table).toHaveBeenCalledWith({
      ref: { connectionId: 'c1', database: 'shop', schema: 'public', name: 'orders', kind: 'table' },
    });
  });
});

describe('schema provider in a tab', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  it('serves the tab session scope from the mock core', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    await until(() => tab.session.value !== null);
    const schema = await tab.schemaProvider.load();
    expect(schema.tables.some((t) => t.name === 'orders')).toBe(true);
  });
});
