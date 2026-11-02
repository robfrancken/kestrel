import type { DriverCapabilities, EngineId, ObjectKind, ObjectRef } from '@suite/contracts';
import { createMockCoreClient } from '@suite/mock-core/testing';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useConnectionsStore } from '#app/shell/stores/connections';
import type { MenuContext, MenuContribution } from '#app/shell/types';
import feature from '../feature';
import { useTransferUiStore } from '../stores/ui';
import { CONNECTION_IDS, mountTransfer, type TestApp } from './helpers';

// WP 2.5 item 6: menu contributions in objectContext, resultToolbar, tableToolbar and app.file, each hidden where
// it doesn't apply.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const conn = CONNECTION_IDS.prodEu;
const ref = (kind: ObjectKind, name = 'orders'): ObjectRef => ({
  connectionId: conn,
  database: 'shop',
  schema: 'public',
  name,
  kind,
});

function context(patch: Partial<MenuContext> = {}): MenuContext {
  return {
    platform: 'darwin',
    'applet.id': 'database',
    'connection.id': conn,
    'connection.engine': 'postgres',
    'connection.environment': 'production',
    'connection.state': 'ready',
    'connection.capabilities': null,
    'safety.level': 'confirmWrites',
    'tab.id': null,
    'tab.type': null,
    focus: 'other',
    'grid.hasSelection': false,
    'grid.editable': false,
    'editor.hasSelection': false,
    'query.running': false,
    commandExists: () => true,
    ...patch,
  };
}

function entry(menu: MenuContribution['menu'], command: string, multiple = false): MenuContribution {
  const found = feature.menus?.find(
    (m) => m.menu === menu && m.command === command && (m.multiple ?? false) === multiple,
  );
  if (!found) throw new Error(`No ${command} in ${menu}`);
  return found;
}

const shown = (m: MenuContribution, ctx: MenuContext): boolean => m.when?.(ctx) ?? true;

describe('objectContext', () => {
  it('offers Export… on tables and views, with the table as the source', () => {
    const m = entry('objectContext', 'transfer.export');
    for (const kind of ['table', 'view', 'materializedView', 'foreignTable', 'partition'] as const)
      expect(shown(m, context({ target: { ref: ref(kind) } })), kind).toBe(true);
    expect(m.args?.(context({ target: { ref: ref('table') } }))).toEqual({
      source: { kind: 'table', ref: ref('table'), filters: null, sort: [] },
    });
  });

  it('hides Export… on other objects and without a target', () => {
    const m = entry('objectContext', 'transfer.export');
    for (const kind of ['schema', 'database', 'function', 'index', 'sequence'] as const)
      expect(shown(m, context({ target: { ref: ref(kind) } })), kind).toBe(false);
    expect(shown(m, context())).toBe(false);
  });

  it('offers Import CSV… on tables only', () => {
    const m = entry('objectContext', 'transfer.importCsv');
    expect(shown(m, context({ target: { ref: ref('table') } }))).toBe(true);
    expect(m.args?.(context({ target: { ref: ref('table') } }))).toEqual({ ref: ref('table') });
    for (const kind of ['view', 'schema', 'function'] as const)
      expect(shown(m, context({ target: { ref: ref(kind) } })), kind).toBe(false);
  });
});

// Back up… and Restore… where people look for them: the explorer's database node, and the schema node on Postgres,
// whose database they back up (the dialog takes no schema).
describe('objectContext: back up and restore', () => {
  const commands = ['transfer.backup', 'transfer.restore'];
  const database = (name: string): ObjectRef => ({
    connectionId: conn,
    database: name,
    schema: null,
    name,
    kind: 'database',
  });

  it("offers them on a database node, for that node's database", () => {
    for (const command of commands) {
      const m = entry('objectContext', command);
      const ctx = context({ 'connection.engine': 'mysql', target: { ref: database('shop_archive') } });
      expect(shown(m, ctx), command).toBe(true);
      expect(m.args?.(ctx), command).toEqual({ connectionId: conn, database: 'shop_archive' });
    }
  });

  it("offers them on a Postgres schema node, for the schema's database", () => {
    for (const command of commands) {
      const m = entry('objectContext', command);
      const ctx = context({ target: { ref: ref('schema', 'public') } });
      expect(shown(m, ctx), command).toBe(true);
      expect(m.args?.(ctx), command).toEqual({ connectionId: conn, database: 'shop' });
    }
  });

  it('hides them on schemas of other engines, on other objects and without a target', () => {
    for (const command of commands) {
      const m = entry('objectContext', command);
      expect(
        shown(m, context({ 'connection.engine': 'sqlserver', target: { ref: ref('schema') } })),
        command,
      ).toBe(false);
      for (const kind of ['table', 'view', 'function'] as const)
        expect(shown(m, context({ target: { ref: ref(kind) } })), `${command} ${kind}`).toBe(false);
      expect(shown(m, context()), command).toBe(false);
    }
  });
});

// WP 5.3 plan Q9: an engine without backups (SQL Server, DuckDB, libSQL: `capabilities.backup` null) shows no Back
// up… or Restore…, which would open a dialog that only ends in UNSUPPORTED.
describe('back up and restore follow the driver’s capabilities', () => {
  const commands = ['transfer.backup', 'transfer.restore'];
  const database: ObjectRef = {
    connectionId: conn,
    database: 'shop',
    schema: null,
    name: 'shop',
    kind: 'database',
  };
  const capabilitiesOf = async (): Promise<Record<string, DriverCapabilities>> =>
    Object.fromEntries((await createMockCoreClient().drivers.list()).map((d) => [d.engine, d.capabilities]));

  it.each([
    ['sqlserver', false],
    ['duckdb', false],
    ['libsql', false],
    ['postgres', true],
    ['mysql', true],
    ['sqlite', true],
  ] as const)('on %s: shown %s', async (engine: EngineId, expected) => {
    const capabilities = (await capabilitiesOf())[engine] ?? null;
    expect(capabilities).not.toBeNull();
    const open = { 'connection.engine': engine, 'connection.capabilities': capabilities };
    for (const command of commands) {
      expect(
        shown(entry('objectContext', command), context({ ...open, target: { ref: database } })),
        command,
      ).toBe(expected);
      expect(shown(entry('app.file', command), context(open)), command).toBe(expected);
    }
  });
});

describe('connectionContext', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it("offers Back up… and Restore… on a connection list row, for the row's connection", () => {
    for (const command of ['transfer.backup', 'transfer.restore']) {
      const m = entry('connectionContext', command);
      // The list shows while no connection is open in the window.
      const ctx = context({ 'connection.id': null, target: { connectionId: CONNECTION_IDS.stagingShop } });
      expect(shown(m, ctx), command).toBe(true);
      expect(m.args?.(ctx), command).toEqual({ connectionId: CONNECTION_IDS.stagingShop });
      expect(shown(m, context({ 'connection.id': null })), command).toBe(false);
    }
  });

  it('hides them on a row whose connection is open here on an engine without backups', async () => {
    const client = createMockCoreClient();
    const { id } = await client.connections.save({
      draft: {
        name: 'orders',
        engine: 'sqlserver',
        groupId: null,
        color: null,
        environment: 'development',
        safeMode: 'default',
        host: 'mssql.example.test',
        port: 1433,
        socketPath: null,
        database: null,
        user: 'sa',
        file: null,
        ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
        ssh: null,
        options: {},
        secretPolicy: {},
      },
    });
    useConnectionsStore().opened(await client.connections.open({ id }));
    for (const command of ['transfer.backup', 'transfer.restore']) {
      const m = entry('connectionContext', command);
      expect(shown(m, context({ 'connection.id': null, target: { connectionId: id } })), command).toBe(false);
      expect(shown(m, context({ target: { connectionId: CONNECTION_IDS.stagingShop } })), command).toBe(true);
    }
  });
});

describe('objectContext with several objects selected', () => {
  it('offers Export… for several tables and views, with a tables source', () => {
    const m = entry('objectContext', 'transfer.export', true);
    const refs = [ref('table'), ref('view', 'order_totals')];
    const ctx = context({ target: { ref: refs[0], refs } });
    expect(shown(m, ctx)).toBe(true);
    expect(m.args?.(ctx)).toEqual({ source: { kind: 'tables', refs } });
  });

  it('hides it when any selected object has no rows to export', () => {
    const m = entry('objectContext', 'transfer.export', true);
    const refs = [ref('table'), ref('function', 'f')];
    expect(shown(m, context({ target: { ref: refs[0], refs } }))).toBe(false);
    expect(shown(m, context({ target: { ref: ref('table') } }))).toBe(false);
  });
});

describe('tableToolbar', () => {
  it('exports the toolbar table, and hides without one', () => {
    const m = entry('tableToolbar', 'transfer.export');
    expect(shown(m, context({ target: { ref: ref('table') } }))).toBe(true);
    expect(m.args?.(context({ target: { ref: ref('table') } }))).toEqual({
      source: { kind: 'table', ref: ref('table'), filters: null, sort: [] },
    });
    expect(shown(m, context())).toBe(false);
  });

  // #79: the table browser's Export… exports what the table shows.
  it("exports with the table's filters and sort", () => {
    const m = entry('tableToolbar', 'transfer.export');
    const filters = {
      type: 'group' as const,
      id: 'g',
      enabled: true,
      op: 'and' as const,
      items: [
        {
          type: 'condition' as const,
          id: 'c',
          enabled: true,
          column: 'id',
          operator: 'eq' as const,
          value: 1,
        },
      ],
    };
    const sort = [{ column: 'id', direction: 'desc' as const }];
    expect(m.args?.(context({ target: { ref: ref('table'), filters, sort } }))).toEqual({
      source: { kind: 'table', ref: ref('table'), filters, sort },
    });
  });
});

describe('resultToolbar', () => {
  it('shows on any result toolbar, without a selected cell', () => {
    const m = entry('resultToolbar', 'transfer.export');
    expect(shown(m, context({ 'tab.id': 'tab-1', target: { tabId: 'tab-1' } }))).toBe(true);
    expect(shown(m, context())).toBe(false);
  });

  it('exports the result the toolbar names, or the result id the toolbar adds to the args', async () => {
    app = await mountTransfer(conn);
    const m = entry('resultToolbar', 'transfer.export');
    expect(m.args?.(context({ target: { tabId: 'tab-1', resultId: 'result-9' } }))).toEqual({
      source: { kind: 'result', resultId: 'result-9' },
    });
    // The query tab's result toolbar merges `resultId` into whatever args the entry returns.
    const args = { ...(m.args?.(context({ target: { tabId: 'tab-1' } })) as object), resultId: 'result-7' };
    await app.shell.featureContext.commands.execute('transfer.export', args);
    expect(useTransferUiStore().dialog).toEqual({
      kind: 'export',
      source: { kind: 'result', resultId: 'result-7' },
    });
  });

  // ROB-123: the query tab says when the result has commits laid over it, so the dialog can say what it leaves out.
  it('passes on that the result has changes saved since the query ran', async () => {
    app = await mountTransfer(conn);
    const m = entry('resultToolbar', 'transfer.export');
    const args = m.args?.(context({ target: { tabId: 'tab-1', resultId: 'result-9', committed: true } }));
    expect(args).toEqual({ source: { kind: 'result', resultId: 'result-9' }, committed: true });
    await app.shell.featureContext.commands.execute('transfer.export', args);
    expect(useTransferUiStore().dialog).toEqual({
      kind: 'export',
      source: { kind: 'result', resultId: 'result-9' },
      committed: true,
    });
  });
});

describe('app.file', () => {
  it('offers Run SQL file…, Back up… and Restore… with an open connection only', () => {
    for (const command of ['transfer.runSqlFile', 'transfer.backup', 'transfer.restore']) {
      const m = entry('app.file', command);
      expect(shown(m, context()), command).toBe(true);
      expect(shown(m, context({ 'connection.id': null })), command).toBe(false);
      expect(m.args?.(context()) ?? {}, command).toEqual({ connectionId: conn });
    }
  });
});
