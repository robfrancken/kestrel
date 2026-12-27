import type { TableStructure } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import ColumnsSection from '../components/sections/ColumnsSection.vue';
import InfoSection from '../components/sections/InfoSection.vue';
import { STRUCTURE_CONTEXT } from '../composables/context';
import catalog from '../locales/en.json';
import {
  byTestId,
  CONNECTION_IDS,
  eventually,
  findRef,
  fixtureRelations,
  mountStructure,
  openStructure,
  settle,
  showSection,
  waitFor,
  waitForEditorText,
  type TestApp,
} from './helpers';

// WP 2.4 item 1 and acceptance criterion 1: the structure tab shows every section of schema.table, read-only for
// views, and refreshes on schema.invalidated.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const text = (id: string): string => byTestId(id)?.textContent?.trim() ?? '';
const click = async (id: string): Promise<void> => {
  (await waitFor(id)).click();
  await settle();
};
/** What an element shows: its text plus the values of the form fields inside it. */
const shown = (id: string): string => {
  const element = byTestId(id);
  if (!element) return '';
  const fields = [...element.querySelectorAll('input, textarea, select')].map(
    (field) => (field as HTMLInputElement).value,
  );
  const own = element instanceof HTMLTextAreaElement ? [element.value] : [];
  return [element.textContent ?? '', ...own, ...fields].join(' ');
};

describe('structure tab', () => {
  it('structure.open opens a structure tab titled after the object', async () => {
    app = await mountStructure();
    const ref = await findRef(app, CONNECTION_IDS.localSqlite, 'customers');
    await openStructure(app, ref);
    const active = app.shell.tabs.active();
    expect(active?.type).toBe('structure');
    expect(active?.title).toBe('customers');
    expect(active?.payload).toMatchObject({ mode: 'edit', ref: { name: 'customers' } });

    // Opening the same object again focuses the existing tab.
    await app.shell.featureContext.commands.execute('structure.open', { ref });
    await settle();
    expect(app.shell.workspace.activeBucket?.tabs.filter((t) => t.type === 'structure')).toHaveLength(1);
  });

  for (const [label, connectionId] of [
    ['SQLite', CONNECTION_IDS.localSqlite],
    ['Postgres', CONNECTION_IDS.prodEu],
  ] as const) {
    it(`shows every section for every ${label} fixture table and view`, async () => {
      app = await mountStructure(connectionId);
      const core = app.shell.featureContext.core;
      const refs = await fixtureRelations(app, connectionId);
      expect(refs.length).toBeGreaterThan(10);
      for (const ref of refs) {
        const structure: TableStructure = await core.schema.table({ ref });
        await openStructure(app, ref);
        expect(byTestId('structure.loaded')?.getAttribute('data-ref')).toBe(ref.name);

        const relation = ref.kind === 'table';
        // UI-15: a table opens its editor (openStructure); a view shows the overview, read-only.
        const columns = relation ? await showSection('columns') : await waitFor('structure.overview.columns');
        for (const column of structure.columns) {
          const row = byTestId(`structure.column.${column.name}`);
          expect(row, `${ref.name}.${column.name}`).not.toBeNull();
          expect(row?.getAttribute('data-type')).toBe(column.dataType);
        }
        expect(columns.querySelectorAll('[data-testid^="structure.column."][data-type]')).toHaveLength(
          structure.columns.length,
        );

        expect(byTestId('structure.section.indexes') !== null).toBe(relation);
        expect(byTestId('structure.section.foreignKeys') !== null).toBe(relation);
        expect(byTestId('structure.section.constraints') !== null).toBe(relation);
        expect(byTestId('structure.section.triggers') !== null).toBe(relation);
        if (relation) {
          await showSection('indexes');
          for (const index of structure.indexes) {
            expect(byTestId(`structure.index.${index.name}`), index.name).not.toBeNull();
            expect(shown(`structure.index.${index.name}`)).toContain(index.name);
          }
          await showSection('foreignKeys');
          for (const fk of structure.foreignKeys) {
            expect(shown(`structure.foreignKey.${fk.name}`)).toContain(fk.name);
            expect(shown(`structure.foreignKey.${fk.name}`)).toContain(fk.referencedTable);
          }
          await showSection('constraints');
          for (const check of structure.checks) {
            expect(shown(`structure.check.${check.name}`)).toContain(check.name);
            expect(shown(`structure.check.${check.name}`)).toContain(check.expression);
          }
          for (const unique of structure.uniques)
            expect(shown(`structure.unique.${unique.name}`)).toContain(unique.name);
          await showSection('triggers');
          for (const trigger of structure.triggers) {
            expect(text('structure.triggers')).toContain(trigger.name);
            expect(text('structure.triggers')).toContain(trigger.timing);
          }
        }

        if (relation) await showSection('info');
        else await click('structure.overview.more.toggle');
        for (const [key, value] of Object.entries(structure.info)) {
          expect(text(`structure.info.${key}`)).toContain(value);
        }
        if (structure.comment)
          expect(shown('structure.info.comment') || shown('structure.info.commentInput')).toContain(
            structure.comment,
          );
      }
    }, 400_000);
  }

  it('shows views read-only: the columns, with the definition and details under More', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    await openStructure(app, await findRef(app, CONNECTION_IDS.prodEu, 'active_products'));
    expect(byTestId('structure.edit')).toBeNull();
    expect(byTestId('structure.section.columns')).toBeNull();
    expect(byTestId('structure.overview.indexes')).toBeNull();
    const overview = await waitFor('structure.overview');
    expect(overview.querySelector('input, select, textarea, button[data-testid*="drop"]')).toBeNull();
    expect(byTestId('structure.toolbar.review')).toBeNull();
    expect(byTestId('structure.header.view')).toBeNull();
    expect(byTestId('structure.header.indexes')).toBeNull();
    await click('structure.overview.more.toggle');
    await waitFor('structure.ddl');
    await waitFor('structure.info');
  });

  it('reads a table in words, and opens the editor from Change the structure…', async () => {
    app = await mountStructure(CONNECTION_IDS.prodEu);
    const ref = await findRef(app, CONNECTION_IDS.prodEu, 'orders');
    const structure = await app.shell.featureContext.core.schema.table({ ref });
    await openStructure(app, ref, { overview: true });
    expect(text('structure.header.title')).toBe('orders');
    // Board NebStructure: the header as the Data view's, its facts as chips beside the connection's.
    expect(text('structure.header.database')).toBe('prod-eu');
    expect(text('structure.header.columns')).toBe(`${structure.columns.length} columns`);
    expect(text('structure.header.indexes')).toBe(`${structure.indexes.length} indexes`);
    expect(byTestId('structure.header.view.structure')?.getAttribute('data-state')).toBe('active');
    const key = structure.columns.find((c) => c.isPrimaryKey);
    // UI-27 (board NebStructure): the key as a badge beside the type, a link as a chip.
    if (key) {
      expect(text(`structure.column.${key.name}`)).toContain(key.dataType);
      expect(text(`structure.column.${key.name}`)).toContain('Primary key');
    }
    const fk = structure.foreignKeys.find((f) => f.columns.length === 1);
    if (fk)
      expect(text(`structure.column.${fk.columns[0]}`)).toContain(
        `→ ${fk.referencedTable}.${fk.referencedColumns[0]}`,
      );
    for (const from of structure.referencedBy)
      expect(text('structure.overview.referencedBy')).toContain(`${from.table}.${from.columns.join(', ')}`);
    for (const index of structure.indexes)
      expect(byTestId(`structure.overview.index.${index.name}`)?.textContent).toContain(index.name);
    expect(byTestId('structure.section.columns')).toBeNull();
    await click('structure.edit');
    await waitFor('structure.section.columns');
    await click('structure.toolbar.done');
    await waitFor('structure.overview');
  });

  it('shows the DDL in a read-only SQL editor', async () => {
    app = await mountStructure();
    const ref = await findRef(app, CONNECTION_IDS.localSqlite, 'orders');
    const { sql } = await app.shell.featureContext.core.schema.ddl({ ref });
    await openStructure(app, ref);
    await showSection('ddl');
    const shown = await waitForEditorText('structure.ddl');
    expect(shown).toBe(sql);
    expect(byTestId('structure.ddl')?.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe(
      'false',
    );
  });

  it('refreshes an open structure tab when schema.invalidated names its table', async () => {
    app = await mountStructure();
    const ref = await findRef(app, CONNECTION_IDS.localSqlite, 'customers');
    await openStructure(app, ref);
    await showSection('columns');
    expect(byTestId('structure.column.nickname')).toBeNull();
    const core = app.shell.featureContext.core;
    const op = {
      kind: 'alterTable' as const,
      ref,
      changes: [
        {
          kind: 'addColumn' as const,
          column: {
            name: 'nickname',
            dataType: 'TEXT',
            nullable: true,
            default: { kind: 'none' as const },
            autoIncrement: false,
            comment: null,
            collation: null,
          },
        },
      ],
    };
    const preview = await core.structure.preview({
      connectionId: ref.connectionId,
      database: ref.database,
      op,
    });
    await core.structure.apply({
      connectionId: ref.connectionId,
      database: ref.database,
      op,
      ...(preview.confirmation ? { confirmationToken: preview.confirmation.token } : {}),
    });
    await eventually(() => expect(byTestId('structure.column.nickname')).not.toBeNull());
  });
});

describe('Columns section', () => {
  it('shows generated columns read-only, with their expression', () => {
    const wrapper = mountColumns({ generated: { expression: 'price * qty', stored: true } });
    const row = wrapper.find('[data-testid="structure.column.total"]');
    expect(row.attributes('data-generated')).toBe('true');
    expect(row.text()).toContain('price * qty');
    expect(row.find('input').exists()).toBe(false);
    wrapper.unmount();
  });

  // Theming design §6: the primary-key marker takes the theme's warning colour, not a palette colour.
  it('marks the primary key in the warning colour', () => {
    const wrapper = mountColumns({ isPrimaryKey: true });
    expect(wrapper.find('[data-testid="structure.column.total"] .text-warning').exists()).toBe(true);
    wrapper.unmount();
  });
});

const emptyTable: TableStructure = {
  ref: { connectionId: 'c', database: 'dev', schema: 'public', name: 'orders', kind: 'table' },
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
};

// WP 5.6 (plan §2.3, PGC-4): Amazon Redshift's distribution and sort keys, and its keys not being enforced.
describe('Info section', () => {
  it('labels Redshift’s distribution style and key, sort key and constraints', () => {
    const info = {
      distStyle: 'KEY',
      distKey: 'customer_id',
      sortKey: 'COMPOUND (created_at, id)',
      constraints: 'Not enforced',
    };
    const wrapper = mount(InfoSection, {
      props: { structure: { ...emptyTable, info }, editor: null },
      global: {
        provide: { [STRUCTURE_CONTEXT as symbol]: { i18n: { t: (key: string) => translate(key) ?? key } } },
      },
    });
    expect(wrapper.findAll('dt').map((dt) => dt.text())).toEqual([
      'Distribution style',
      'Distribution key',
      'Sort key',
      'Constraints',
      'Comment',
    ]);
    expect(wrapper.find('[data-testid="structure.info.sortKey"]').text()).toBe('COMPOUND (created_at, id)');
    wrapper.unmount();
  });
});

/** The Columns section, read-only, for one column `total` with `overrides`. */
function mountColumns(overrides: Partial<TableStructure['columns'][number]>) {
  const structure: TableStructure = {
    ref: { connectionId: 'c', database: 'main', schema: null, name: 't', kind: 'table' },
    columns: [
      {
        name: 'total',
        ordinal: 1,
        dataType: 'numeric',
        baseType: 'numeric',
        length: null,
        precision: null,
        scale: null,
        nullable: true,
        default: null,
        autoIncrement: false,
        identity: null,
        generated: null,
        comment: null,
        collation: null,
        enumValues: null,
        isPrimaryKey: false,
        foreignKey: null,
        ...overrides,
      },
    ],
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
  };
  const t = (key: string): string => key;
  return mount(ColumnsSection, {
    props: { structure, editor: null },
    global: {
      provide: {
        [STRUCTURE_CONTEXT as symbol]: {
          i18n: { t: (key: string, params?: Record<string, unknown>) => translate(key, params) ?? t(key) },
        },
      },
    },
  });
}

/** A tiny translator over the feature's catalog, for components mounted without the shell. */
function translate(key: string, params: Record<string, unknown> = {}): string | null {
  let node: unknown = catalog;
  for (const part of key.split('.')) node = (node as Record<string, unknown> | undefined)?.[part];
  if (typeof node !== 'string') return null;
  return node.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  });
}
