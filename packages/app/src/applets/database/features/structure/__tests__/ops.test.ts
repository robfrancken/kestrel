import type { ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { confirmingVariants } from '#app/shared/components/__tests__/buttons';
import { dropTakesCascade } from '../composables/engine-options';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  detectAsCockroachdb,
  eventually,
  findRef,
  mountStructure,
  openEngine,
  openStructure,
  settle,
  type,
  waitFor,
  waitForEditorText,
  type TestApp,
} from './helpers';
import { off } from '#app/shell/__tests__/tooltip';

// WP 2.4 item 5 (acceptance criterion 4): drop, truncate, rename, create schema and create database, each a dialog
// with a preview and confirmation; dropping on prod-eu needs the typed connection name.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(async () => {
  app?.unmount();
  app = null;
  await settle();
});

async function run(command: string, args: unknown): Promise<string> {
  await (app as TestApp).shell.featureContext.commands.execute(command, args);
  await waitFor('structure.review', 20_000);
  return waitForEditorText('structure.review.statements');
}

const objects = async (connectionId: string, database: string | null, schema: string | null) =>
  (await (app as TestApp).shell.featureContext.core.schema.objects({ connectionId, database, schema })).map(
    (n) => n.ref.name,
  );

describe('object operations', () => {
  it('drops a table after the preview, and closes its structure tab', async () => {
    app = await mountStructure(CONNECTION_IDS.localSqlite);
    const ref = await findRef(app, CONNECTION_IDS.localSqlite, 'store_hours');
    await openStructure(app, ref);
    const sql = await run('structure.drop', { ref });
    expect(sql).toContain('DROP TABLE');
    expect(byTestId('structure.review')?.textContent).toContain(
      'Drop table main.store_hours on local.sqlite (local)?',
    );
    expect(byTestId('structure.drop.cascade')).toBeNull();
    // One confirming button, and it is the soft destructive one (never a primary beside it).
    expect(confirmingVariants(byTestId('structure.review'))).toEqual(['destructive']);
    expect(byTestId('structure.review.statements')?.className).toContain('bg-surface-1');
    await click('structure.review.apply');
    await eventually(() => expect(byTestId('structure.review')).toBeNull());
    expect(await objects(CONNECTION_IDS.localSqlite, ref.database, ref.schema)).not.toContain('store_hours');
    await eventually(() =>
      expect(app?.shell.workspace.activeBucket?.tabs.some((t) => t.type === 'structure')).toBe(false),
    );
  });

  it('offers cascade where the engine supports it, and updates the preview', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const ref = await findRef(app, CONNECTION_IDS.prodEu, 'customers');
    expect(await run('structure.drop', { ref })).not.toContain('CASCADE');
    await click('structure.drop.cascade');
    await eventually(async () =>
      expect(await waitForEditorText('structure.review.statements')).toContain('CASCADE'),
    );
  });

  // WP 5.6 (plan §2.9): CockroachDB and Amazon Redshift both take DROP … CASCADE.
  for (const engine of ['cockroachdb', 'redshift'] as const)
    it(`offers cascade on ${engine}`, async () => {
      app = await mountStructure(CONNECTION_IDS.localSqlite);
      const id = await openEngine(app, engine);
      const ref = await findRef(app, id, 'customers');
      expect(await run('structure.drop', { ref })).not.toContain('CASCADE');
      await click('structure.drop.cascade');
      await eventually(async () =>
        expect(await waitForEditorText('structure.review.statements')).toContain('CASCADE'),
      );
    });

  // WP 5.6 (review of #456): CASCADE by engine and object kind. CockroachDB implements none for routines or types.
  it('takes CASCADE only where the engine’s DROP of that kind has it', () => {
    for (const [engine, kind, takes] of [
      ['postgres', 'table', true],
      ['postgres', 'function', true],
      ['postgres', 'database', false],
      ['cockroachdb', 'table', true],
      ['cockroachdb', 'database', true],
      ['cockroachdb', 'function', false],
      ['cockroachdb', 'procedure', false],
      ['cockroachdb', 'type', false],
      ['redshift', 'table', true],
      ['redshift', 'function', true],
      ['redshift', 'procedure', false],
      ['redshift', 'database', false],
      ['mysql', 'table', false],
      [null, 'table', false],
    ] as const)
      expect(dropTakesCascade(engine, kind), `${engine} ${kind}`).toBe(takes);
  });

  it('offers no cascade to drop a Redshift procedure', async () => {
    app = await mountStructure(CONNECTION_IDS.localSqlite);
    const id = await openEngine(app, 'redshift');
    await run('structure.drop', { ref: await findRef(app, id, 'refresh_monthly_sales') });
    expect(byTestId('structure.drop.cascade')).toBeNull();
  });

  it('offers CockroachDB’s options, not PostgreSQL’s, on a PostgreSQL connection detected as CockroachDB', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const fn = await findRef(app, CONNECTION_IDS.prodEu, 'order_total');
    const table = await findRef(app, CONNECTION_IDS.prodEu, 'carts');
    detectAsCockroachdb(CONNECTION_IDS.prodEu);
    await run('structure.drop', { ref: fn });
    expect(byTestId('structure.drop.cascade')).toBeNull();
    await click('structure.review.cancel');
    await eventually(() => expect(byTestId('structure.review')).toBeNull());
    await run('structure.truncate', { ref: table });
    expect(byTestId('structure.truncate.restartIdentity')).toBeNull();
    expect(byTestId('structure.truncate.cascade')).toBeNull();
  });

  it('requires the typed connection name to drop on production (prod-eu)', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const ref = await findRef(app, CONNECTION_IDS.prodEu, 'store_hours');
    await run('structure.drop', { ref });
    expect(byTestId('structure.review.typedName')?.textContent).toContain('prod-eu');
    await click('structure.review.apply');
    const typed = (await waitFor('shell.dialog.typedName')) as HTMLInputElement;
    expect(byTestId('shell.dialog.confirm')?.hasAttribute('disabled')).toBe(true);
    typed.value = 'prod-eu';
    typed.dispatchEvent(new Event('input'));
    await settle();
    await click('shell.dialog.confirm');
    await eventually(() => expect(byTestId('structure.review')).toBeNull());
    expect(await objects(CONNECTION_IDS.prodEu, ref.database, ref.schema)).not.toContain('store_hours');
  });

  it('cancelling the typed-name confirmation drops nothing', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const ref = await findRef(app, CONNECTION_IDS.prodEu, 'store_hours');
    await run('structure.drop', { ref });
    await click('structure.review.apply');
    await waitFor('shell.dialog.typedName');
    await click('shell.dialog.cancel');
    await settle();
    expect(byTestId('structure.review')).not.toBeNull();
    expect(await objects(CONNECTION_IDS.prodEu, ref.database, ref.schema)).toContain('store_hours');
  });

  it('truncates with restart identity and cascade where supported', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const ref = await findRef(app, CONNECTION_IDS.prodEu, 'carts');
    expect(await run('structure.truncate', { ref })).toContain('TRUNCATE TABLE');
    await click('structure.truncate.restartIdentity');
    await click('structure.truncate.cascade');
    await eventually(async () =>
      expect(await waitForEditorText('structure.review.statements')).toContain('RESTART IDENTITY CASCADE'),
    );
    app.unmount();

    app = await mountStructure(CONNECTION_IDS.localSqlite);
    const lite = await findRef(app, CONNECTION_IDS.localSqlite, 'carts');
    expect(await run('structure.truncate', { ref: lite })).toContain('DELETE FROM');
    expect(byTestId('structure.truncate.cascade')).toBeNull();
    await click('structure.review.apply');
    await eventually(() => expect(byTestId('structure.review')).toBeNull());
  });

  it('renames a table and retitles its open structure tab', async () => {
    app = await mountStructure(CONNECTION_IDS.localSqlite);
    const ref = await findRef(app, CONNECTION_IDS.localSqlite, 'coupons');
    await openStructure(app, ref);
    await app.shell.featureContext.commands.execute('structure.rename', { ref });
    await waitFor('structure.review', 20_000);
    expect(off('structure.review.apply')).toBe(true);
    const reason = (): string | null =>
      byTestId('structure.review.disabledReason')?.textContent?.trim() ?? null;
    expect(reason()).toBe('Type a name that differs from the current one');
    await type('structure.rename.name', ' ');
    expect(reason()).toBe('Type a new name');
    await type('structure.rename.name', 'vouchers');
    expect(await waitForEditorText('structure.review.statements')).toContain('vouchers');
    await eventually(() => expect(reason()).toBeNull());
    await click('structure.review.apply');
    await eventually(() => expect(byTestId('structure.review')).toBeNull());
    const names = await objects(CONNECTION_IDS.localSqlite, ref.database, ref.schema);
    expect(names).toContain('vouchers');
    expect(names).not.toContain('coupons');
    const tab = app.shell.tabs.active();
    expect(tab?.title).toBe('vouchers');
    expect((tab?.payload as { ref: ObjectRef }).ref.name).toBe('vouchers');
    // The tab shows the renamed table, not an error about the old name.
    await eventually(() => expect(byTestId('structure.loaded')?.getAttribute('data-ref')).toBe('vouchers'));
    expect(byTestId('structure.tab')?.textContent).not.toContain("Couldn't load");
  });

  it('creates a schema where the engine has schemas', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    expect(app.shell.commands.get('structure.createSchema')?.when?.(app.shell.context.view)).toBe(true);
    await app.shell.featureContext.commands.execute('structure.createSchema', { database: 'shop' });
    await waitFor('structure.review', 20_000);
    await type('structure.createSchema.name', 'reporting');
    expect(await waitForEditorText('structure.review.statements')).toContain('CREATE SCHEMA "reporting"');
    await click('structure.review.apply');
    await eventually(() => expect(byTestId('structure.review')).toBeNull());
    const schemas = await app.shell.featureContext.core.schema.schemas({
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
    });
    expect(schemas.map((s) => s.name)).toContain('reporting');
    app.unmount();

    app = await mountStructure(CONNECTION_IDS.stagingShop);
    expect(app.shell.commands.get('structure.createSchema')?.when?.(app.shell.context.view)).toBe(false);
  });

  it('creates a database with its options', async () => {
    app = await mountStructure(CONNECTION_IDS.stagingShop);
    await app.shell.featureContext.commands.execute('structure.createDatabase', {});
    await waitFor('structure.review', 20_000);
    await type('structure.createDatabase.name', 'analytics');
    await type('structure.createDatabase.charset', 'utf8mb4');
    await type('structure.createDatabase.collate', 'utf8mb4_bin');
    expect(await waitForEditorText('structure.review.statements')).toContain('CREATE DATABASE');
    await click('structure.review.apply');
    await eventually(() => expect(byTestId('structure.review')).toBeNull());
    const databases = await app.shell.featureContext.core.schema.databases({
      connectionId: CONNECTION_IDS.stagingShop,
    });
    expect(databases).toContain('analytics');
    app.unmount();

    app = await mountStructure(CONNECTION_IDS.localSqlite);
    expect(app.shell.commands.get('structure.createDatabase')?.when?.(app.shell.context.view)).toBe(false);
  });

  it('drops schemas and databases through dropObject', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const schemaRef: ObjectRef = {
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      schema: null,
      name: 'public',
      kind: 'schema',
    };
    expect(await run('structure.drop', { ref: schemaRef })).toContain('DROP SCHEMA "public"');
    await click('structure.review.cancel');
    const databaseRef: ObjectRef = { ...schemaRef, database: null, name: 'shop', kind: 'database' };
    expect(await run('structure.drop', { ref: databaseRef })).toContain('DROP DATABASE "shop"');
  });
});
