import { afterEach, describe, expect, it } from 'vitest';

import { affectedScopes } from '../composables/invalidation';
import { scopeKey, useExplorerStore } from '../stores/explorer';
import {
  click,
  CONNECTION_IDS,
  eventually,
  mountExplorer,
  openInExplorer,
  settle,
  waitFor,
  type TestApp,
  useLayoutStub,
} from './helpers';

// WP 2.1 item 7 and acceptance criterion 6: a schema.invalidated event reloads only the scope it names.

useLayoutStub();
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const PUBLIC = scopeKey('shop', 'public');
const ANALYTICS = scopeKey('shop', 'analytics');
const event = (
  database: string | null,
  schema: string | null,
  ref: null | { database: string | null; schema: string | null } = null,
) => ({
  connectionId: 'c',
  database,
  schema,
  ref: ref ? { connectionId: 'c', name: 'orders', kind: 'table' as const, ...ref } : null,
});

describe('affectedScopes', () => {
  const loaded = [PUBLIC, ANALYTICS, scopeKey('other', 'public')];
  const pg = { database: 'shop', schemas: true, loaded };
  it('names one scope for a schema or an object', () => {
    expect(affectedScopes(event('shop', 'analytics'), pg)).toEqual({ top: false, keys: [ANALYTICS] });
    expect(affectedScopes(event(null, 'analytics'), pg)).toEqual({ top: false, keys: [ANALYTICS] });
    expect(affectedScopes(event('shop', null, { database: 'shop', schema: 'public' }), pg)).toEqual({
      top: false,
      keys: [PUBLIC],
    });
  });
  it('reloads a whole database, or everything, with the top level', () => {
    expect(affectedScopes(event('shop', null), pg)).toEqual({ top: true, keys: [PUBLIC, ANALYTICS] });
    expect(affectedScopes(event(null, null), pg)).toEqual({ top: true, keys: loaded });
    expect(affectedScopes(event('elsewhere', null), pg)).toEqual({ top: false, keys: [] });
  });
  it('treats a database as the scope on engines without schemas', () => {
    const my = {
      database: 'shop',
      schemas: false,
      loaded: [scopeKey('shop', null), scopeKey('shop_archive', null)],
    };
    expect(affectedScopes(event('shop_archive', null), my)).toEqual({
      top: false,
      keys: [scopeKey('shop_archive', null)],
    });
  });
});

// #83: a rename or drop from the structure dialogs left the tree showing the old object.
describe('affectedScopes after a structure change', () => {
  const objectEvent = (
    kind: 'table' | 'schema' | 'database',
    database: string | null,
    schema: string | null,
  ) => ({
    connectionId: 'c',
    database,
    schema,
    ref: { connectionId: 'c', name: 'x', kind, database, schema },
  });

  it("reloads SQLite's only scope for an object whose ref names no database", () => {
    const sqlite = { database: 'main', schemas: false, loaded: [scopeKey('main', null)] };
    expect(affectedScopes(objectEvent('table', null, null), sqlite)).toEqual({
      top: false,
      keys: [scopeKey('main', null)],
    });
  });

  it('reloads the schema list when a schema is renamed or dropped', () => {
    const pg = { database: 'shop', schemas: true, loaded: [PUBLIC, ANALYTICS] };
    expect(affectedScopes(objectEvent('schema', 'shop', 'analytics'), pg)).toEqual({
      top: true,
      keys: [ANALYTICS],
    });
  });

  it('reloads the database list when a database is renamed or dropped', () => {
    const my = { database: 'shop', schemas: false, loaded: [scopeKey('shop', null), scopeKey('old', null)] };
    expect(affectedScopes(objectEvent('database', 'old', null), my)).toEqual({
      top: true,
      keys: [scopeKey('old', null)],
    });
  });
});

describe('the tree on schema.invalidated', () => {
  const store = (a: TestApp) => useExplorerStore(a.app.config.globalProperties.$pinia);

  async function loadBoth(a: TestApp): Promise<void> {
    await openInExplorer(a, CONNECTION_IDS.prodEu);
    await waitFor('explorer.node.table.public.orders');
    await click('explorer.node.schema.analytics');
    await waitFor('explorer.node.table.analytics.page_views');
  }

  it('reloads only the schema it names', async () => {
    app = await mountExplorer();
    await loadBoth(app);
    const before = { public: store(app).objects.get(PUBLIC), analytics: store(app).objects.get(ANALYTICS) };
    await app.shell.core.client.schema.refresh({
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      schema: 'analytics',
    });
    await eventually(() => expect(store(app as TestApp).objects.get(ANALYTICS)).not.toBe(before.analytics));
    await settle(20);
    expect(store(app).objects.get(PUBLIC)).toBe(before.public);
  });

  it('reloads everything loaded for a connection-wide refresh, keeping what was open', async () => {
    app = await mountExplorer();
    await loadBoth(app);
    const before = { public: store(app).objects.get(PUBLIC), analytics: store(app).objects.get(ANALYTICS) };
    await app.shell.featureContext.commands.execute('explorer.refresh');
    await eventually(() => {
      expect(store(app as TestApp).objects.get(PUBLIC)).not.toBe(before.public);
      expect(store(app as TestApp).objects.get(ANALYTICS)).not.toBe(before.analytics);
    });
    await waitFor('explorer.node.table.analytics.page_views');
  });

  it('ignores other connections', async () => {
    app = await mountExplorer();
    await loadBoth(app);
    await app.shell.core.client.connections.open({ id: CONNECTION_IDS.localSqlite });
    const before = store(app).objects.get(PUBLIC);
    await app.shell.core.client.schema.refresh({ connectionId: CONNECTION_IDS.localSqlite });
    await settle(20);
    expect(store(app).objects.get(PUBLIC)).toBe(before);
  });
});
