import { afterEach, describe, expect, it, vi } from 'vitest';

import { duplicateIds, renderBefore } from '#app/shell/__tests__/harness';
import StructureTab from '../components/StructureTab.vue';
import { tableDefinition } from '../composables/diff';
import { draftOf } from '../composables/diff';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  eventually,
  mountStructure,
  select,
  showSection,
  type,
  waitFor,
  waitForEditorText,
  type TestApp,
} from './helpers';

// WP 2.4 item 4 (acceptance criterion 3 on the mock): structure.createTable opens the editor in create mode; the
// table is previewed and applied like any change, then opens in a structure tab.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function startCreate(connectionId: string, database: string | null, schema: string | null) {
  app = await mountStructure(connectionId);
  await app.shell.featureContext.commands.execute('structure.createTable', { database, schema });
  await waitFor('structure.create', 20_000);
  return app;
}

describe('create table', () => {
  it('opens the editor in create mode', async () => {
    const opened = await startCreate(CONNECTION_IDS.localSqlite, 'main', null);
    const tab = opened.shell.tabs.active();
    expect(tab?.type).toBe('structure');
    expect(tab?.title).toBe('New table');
    expect(tab?.payload).toMatchObject({ mode: 'create', database: 'main', schema: null });
    expect(byTestId('structure.create.name')).not.toBeNull();
    for (const section of ['columns', 'indexes', 'foreignKeys', 'constraints', 'options'])
      expect(byTestId(`structure.section.${section}`), section).not.toBeNull();
    expect(byTestId('structure.section.ddl')).toBeNull();
    // Nothing to create without a name and a column.
    expect(byTestId('structure.toolbar.review')?.hasAttribute('disabled')).toBe(true);
  });

  it('says why Review CREATE TABLE is disabled, and what is missing next', async () => {
    await startCreate(CONNECTION_IDS.localSqlite, 'main', null);
    const reason = (): string | null =>
      byTestId('structure.toolbar.review.reason')?.getAttribute('title') ?? null;
    expect(reason()).toBe('Name the table first');
    await type('structure.create.name', 'wishlists');
    expect(reason()).toBe('Give every column a name and a type');
    await showSection('columns');
    await type('structure.column.new1.name', 'id');
    await select('structure.column.new1.type.base', 'INTEGER');
    expect(reason()).toBeNull();
    expect(byTestId('structure.toolbar.review')?.hasAttribute('disabled')).toBe(false);
  });

  it('closes an untouched create tab without asking, and asks once something is entered', async () => {
    const opened = await startCreate(CONNECTION_IDS.localSqlite, 'main', null);
    const first = opened.shell.tabs.active()?.id ?? '';
    expect(await opened.shell.tabs.close(first)).toBe(true);
    expect(byTestId('shell.dialog')).toBeNull();

    await opened.shell.featureContext.commands.execute('structure.createTable', {
      database: 'main',
      schema: null,
    });
    await waitFor('structure.create', 20_000);
    await type('structure.create.name', 'draft');
    const second = opened.shell.tabs.active()?.id ?? '';
    const closing = opened.shell.tabs.close(second);
    await waitFor('shell.dialog');
    await click('shell.dialog.cancel');
    expect(await closing).toBe(false);
  });

  it('shows engine-specific table options', async () => {
    await startCreate(CONNECTION_IDS.localSqlite, 'main', null);
    await showSection('options');
    expect(byTestId('structure.create.option.strict')).not.toBeNull();
    expect(byTestId('structure.create.option.withoutRowid')).not.toBeNull();
    expect(byTestId('structure.create.option.engine')).toBeNull();
    app?.unmount();

    await startCreate(CONNECTION_IDS.stagingShop, 'shop', null);
    await showSection('options');
    expect(byTestId('structure.create.option.engine')).not.toBeNull();
    expect(byTestId('structure.create.option.charset')).not.toBeNull();
    expect(byTestId('structure.create.option.collate')).not.toBeNull();
    expect(byTestId('structure.create.option.strict')).toBeNull();
  });

  it('creates a table with columns, key, index, foreign key, check and comment, then opens it', async () => {
    const opened = await startCreate(CONNECTION_IDS.localSqlite, 'main', null);
    await type('structure.create.name', 'wishlists');
    await showSection('columns');
    await type('structure.column.new1.name', 'id');
    await select('structure.column.new1.type.base', 'INTEGER');
    await click('structure.column.new1.pk');
    await click('structure.columns.add');
    await type('structure.column.new2.name', 'customer_id');
    await select('structure.column.new2.type.base', 'INTEGER');
    await click('structure.column.new2.nullable');

    await showSection('indexes');
    await click('structure.indexes.add');
    await select('structure.index.new1.col.0.name', 'customer_id');
    await showSection('foreignKeys');
    await click('structure.foreignKeys.add');
    await select('structure.foreignKey.new1.table', 'customers');
    await select('structure.foreignKey.new1.col.0.local', 'customer_id');
    await select('structure.foreignKey.new1.col.0.referenced', 'id');
    await showSection('constraints');
    await click('structure.constraints.addCheck');
    await type('structure.check.new1.expression', 'customer_id > 0');
    await showSection('options');
    await type('structure.info.commentInput', 'Saved products');

    await click('structure.toolbar.review');
    await waitFor('structure.review');
    const sql = await waitForEditorText('structure.review.statements');
    expect(sql).toContain('CREATE TABLE');
    expect(sql).toContain('wishlists');
    expect(sql).toContain('PRIMARY KEY');
    expect(sql).toContain('CHECK (customer_id > 0)');
    expect(sql).toContain('REFERENCES');
    await click('structure.review.apply');

    await eventually(() => {
      const tab = opened.shell.tabs.active();
      expect(tab?.payload).toMatchObject({ mode: 'edit', ref: { name: 'wishlists', kind: 'table' } });
    }, 20_000);
    expect(opened.shell.workspace.activeBucket?.tabs.filter((t) => t.type === 'structure')).toHaveLength(1);
    await eventually(() => expect(byTestId('structure.loaded')?.getAttribute('data-ref')).toBe('wishlists'));
    const nodes = await opened.shell.featureContext.core.schema.objects({
      connectionId: CONNECTION_IDS.localSqlite,
      database: 'main',
      schema: null,
    });
    expect(nodes.map((n) => n.ref.name)).toContain('wishlists');
  });

  it('runs from the palette with the active connection’s current database and schema', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    await app.shell.featureContext.commands.execute('structure.createTable');
    await waitFor('structure.create', 20_000);
    expect(app.shell.tabs.active()?.payload).toMatchObject({
      mode: 'create',
      database: 'shop',
      schema: 'public',
    });
  });
});

describe('tableDefinition', () => {
  it('turns the create-mode draft into a TableDefinition', () => {
    const draft = draftOf({
      ref: { connectionId: 'c', database: 'shop', schema: 'public', name: '', kind: 'table' },
      columns: [],
      primaryKey: null,
      indexes: [],
      foreignKeys: [],
      referencedBy: [],
      checks: [],
      uniques: [],
      triggers: [],
      comment: null,
      info: {},
      definition: null,
    });
    draft.columns.push({
      key: 'new1',
      original: null,
      name: 'id',
      type: { base: 'integer', length: null, precision: null, scale: null, raw: null },
      nullable: false,
      default: { kind: 'none' },
      autoIncrement: true,
      comment: '',
      collation: '',
      primaryKey: true,
      dropped: false,
      generated: false,
    });
    draft.comment = 'Things';
    expect(
      tableDefinition(draft, {
        database: 'shop',
        schema: 'public',
        name: ' things ',
        options: { engine: '' },
      }),
    ).toEqual({
      database: 'shop',
      schema: 'public',
      name: 'things',
      columns: [
        {
          name: 'id',
          dataType: 'integer',
          nullable: false,
          default: { kind: 'none' },
          autoIncrement: true,
          comment: null,
          collation: null,
        },
      ],
      primaryKey: ['id'],
      indexes: [],
      foreignKeys: [],
      checks: [],
      uniques: [],
      comment: 'Things',
      options: {},
    });
  });
});

// WP 5.14 (plan §2.4): two create-table tabs on screen at once, as split panes show them.
describe('two create-table tabs on screen', () => {
  it('share no element id, the options included', async () => {
    const opened = await startCreate(CONNECTION_IDS.localSqlite, 'main', null);
    const off = renderBefore(opened, StructureTab, { tab: opened.shell.tabs.active() });
    await eventually(() =>
      expect(document.querySelectorAll('[data-testid="structure.create"]')).toHaveLength(2),
    );
    // Each copy's options open, so their ids are on screen twice too.
    for (const trigger of document.querySelectorAll('[data-testid="structure.section.options"]'))
      trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    await eventually(() =>
      expect(document.querySelectorAll('[data-testid="structure.options"]')).toHaveLength(2),
    );
    expect(duplicateIds()).toEqual([]);
    off();
  });
});
