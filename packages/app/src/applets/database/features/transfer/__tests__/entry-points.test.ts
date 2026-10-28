import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountTestApp, openConnection } from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import feature from '../feature';
import catalog from '../locales/en.json';
import { useTransferUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountTransfer,
  paramsOf,
  run,
  settle,
  text,
  type,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';

// Back up… and Restore… from where people look for them (#backup-discoverable): a connection list row opens its
// connection first, an explorer node backs up its own database, and the palette finds them by the words people use
// ("dump", "pg_dump", "load dump").

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

/** Stands in for the connections feature's `connections.open`: records each call, and opens the connection or not. */
function connectionsStub(answer: () => boolean) {
  const calls: unknown[] = [];
  const stub = defineFeature({
    id: 'connections-stub',
    commands: [
      {
        id: 'connections.open',
        title: 'transfer.category',
        palette: false,
        run: async (args) => {
          calls.push(args);
          if (!answer() || !app) return false;
          await openConnection(app, (args as { connectionId: string }).connectionId);
          return true;
        },
      },
    ],
  });
  return { calls, entry: { applet: 'database', feature: stub } };
}

async function mountClosed(answer: () => boolean): Promise<unknown[]> {
  const stub = connectionsStub(answer);
  app = await mountTestApp({ features: [{ applet: 'database', feature }, stub.entry], catalogs: [catalog] });
  await settle();
  return stub.calls;
}

describe('a connection that is not open in the window', () => {
  it('opens it first, then shows the backup dialog for it', async () => {
    const calls = await mountClosed(() => true);
    // As the connection list runs it: a menu run, which respects the command's `when`, with no connection open.
    await app!.shell.commands.run('transfer.backup', { connectionId: CONNECTION_IDS.stagingShop }, 'menu');
    expect(calls).toEqual([{ connectionId: CONNECTION_IDS.stagingShop }]);
    await waitFor('transfer.backup.dialog', 15_000);
    expect(text('transfer.backup.target')).toContain('staging-shop');
  });

  it('opens it first for Restore… too', async () => {
    const calls = await mountClosed(() => true);
    await app!.shell.commands.run('transfer.restore', { connectionId: CONNECTION_IDS.stagingShop }, 'menu');
    expect(calls).toEqual([{ connectionId: CONNECTION_IDS.stagingShop }]);
    await waitFor('transfer.restore.dialog', 15_000);
  });

  it('shows no dialog when opening it fails or is cancelled', async () => {
    const calls = await mountClosed(() => false);
    await run(app!, 'transfer.backup', { connectionId: CONNECTION_IDS.stagingShop });
    expect(calls).toHaveLength(1);
    expect(useTransferUiStore().dialog).toBeNull();
  });

  it('says how to pick a connection when run from the palette with none open', async () => {
    const calls = await mountClosed(() => true);
    expect(app!.shell.commands.paletteCommands().map((c) => c.id)).toContain('transfer.backup');
    const show = vi.spyOn(app!.shell.featureContext.toasts, 'show');
    await app!.shell.commands.run('transfer.backup', undefined, 'palette');
    expect(show.mock.calls[0]?.[0]).toMatchObject({ kind: 'info', title: 'Back up…' });
    expect(show.mock.calls[0]?.[0].description).toContain('choose Back up…');
    expect(calls).toEqual([]);
    expect(useTransferUiStore().dialog).toBeNull();
  });

  // WP 5.3 plan Q9: an engine without backups says so, from the palette or a connection list row, instead of
  // opening a dialog that only ends in UNSUPPORTED.
  it('says a connection whose engine has no backups has none, and opens no dialog', async () => {
    app = await mountTestApp({ features: [{ applet: 'database', feature }], catalogs: [catalog] });
    const { id } = await app.shell.core.client.connections.save({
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
    await openConnection(app, id);
    const show = vi.spyOn(app.shell.featureContext.toasts, 'show');
    for (const [command, title] of [
      ['transfer.backup', 'Back up…'],
      ['transfer.restore', 'Restore…'],
    ]) {
      show.mockClear();
      await app.shell.commands.run(command!, { connectionId: id }, 'palette');
      expect(show.mock.calls[0]?.[0]).toMatchObject({ kind: 'info', title });
      expect(show.mock.calls[0]?.[0].description).toBe(catalog.transfer.noBackups);
      expect(useTransferUiStore().dialog).toBeNull();
    }
  });

  it("doesn't open the window's own connection again", async () => {
    const stub = connectionsStub(() => true);
    app = await mountTestApp({
      features: [{ applet: 'database', feature }, stub.entry],
      catalogs: [catalog],
    });
    await openConnection(app, CONNECTION_IDS.stagingShop);
    await run(app, 'transfer.backup', { connectionId: CONNECTION_IDS.stagingShop });
    expect(stub.calls).toEqual([]);
    expect(useTransferUiStore().dialog).toMatchObject({
      kind: 'backup',
      connectionId: CONNECTION_IDS.stagingShop,
    });
  });
});

describe("an explorer node's database", () => {
  it('backs up the database it names, not only the current one', async () => {
    app = await mountTransfer(CONNECTION_IDS.stagingShop);
    await run(app, 'transfer.backup', { connectionId: CONNECTION_IDS.stagingShop, database: 'shop_archive' });
    await waitFor('transfer.backup.dialog');
    await settle(20);
    expect(text('transfer.backup.target')).toContain('shop_archive');
    const calls = watchRequests(app);
    await type('transfer.backup.path', '/backups/shop_archive.sql');
    await click('transfer.backup.start');
    await settle(30);
    expect(paramsOf(calls, 'transfer.backup')[0]).toMatchObject({
      connectionId: CONNECTION_IDS.stagingShop,
      database: 'shop_archive',
    });
  });

  it('restores into the database it names', async () => {
    app = await mountTransfer(CONNECTION_IDS.stagingShop);
    await run(app, 'transfer.restore', {
      connectionId: CONNECTION_IDS.stagingShop,
      database: 'shop_archive',
    });
    await waitFor('transfer.restore.dialog');
    expect(text('transfer.restore.target')).toContain('shop_archive');
  });
});

describe('the command palette', () => {
  async function search(query: string): Promise<string[]> {
    app!.shell.palette.value = true;
    await settle();
    const input = byTestId('shell.palette.input') as HTMLInputElement;
    input.value = query;
    input.dispatchEvent(new Event('input'));
    await settle();
    return [...document.querySelectorAll('[data-testid^="shell.palette.item."]')].map((el) =>
      (el.getAttribute('data-testid') ?? '').replace('shell.palette.item.', ''),
    );
  }

  it('finds Back up… by "dump", "backup", "pg_dump", "mysqldump" and "export database"', async () => {
    app = await mountTransfer(CONNECTION_IDS.prodEu);
    for (const query of ['dump', 'backup', 'pg_dump', 'mysqldump', 'export database']) {
      const found = await search(query);
      expect(found[0], query).toBe('transfer.backup');
    }
  });

  it('finds Restore… by "load dump" and "import dump"', async () => {
    app = await mountTransfer(CONNECTION_IDS.prodEu);
    for (const query of ['load dump', 'import dump']) {
      const found = await search(query);
      expect(found[0], query).toBe('transfer.restore');
    }
  });
});
