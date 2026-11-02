import type { DriverCapabilities } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { structureLimits } from '../composables/limits';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  findRef,
  mountStructure,
  openStructure,
  showSection,
  type TestApp,
} from './helpers';

// WP 5.5 PR 6 (plan §2.12; review of #484): an engine that takes only some structure changes (ClickHouse) declares
// structureChanges, structureOperations and alterColumnParts. The editor hides what they don't list and disables an
// existing column's fields it can't change, with the reason as their tooltip, so the user learns before the preview.

vi.setConfig({ testTimeout: 60_000 });

const CLICKHOUSE_LISTS = {
  structureChanges: ['addColumn', 'alterColumn', 'dropColumn', 'renameColumn', 'setComment'],
  structureOperations: [
    'createTable',
    'alterTable',
    'dropObject',
    'truncateTable',
    'renameObject',
    'createDatabase',
  ],
  alterColumnParts: ['comment'],
} satisfies Partial<DriverCapabilities>;

const HINT =
  'This engine can’t change this on an existing column. Make the change with ALTER TABLE in a query.';

describe('structureLimits', () => {
  it('allows everything when the engine lists nothing', () => {
    const limits = structureLimits(null);
    expect(limits.change('addIndex')).toBe(true);
    expect(limits.operation('createSchema')).toBe(true);
    expect(limits.field('type')).toBe(true);
    expect(limits.field('name')).toBe(true);
  });

  it('follows the lists, and an existing column’s name follows renameColumn', () => {
    const limits = structureLimits(CLICKHOUSE_LISTS);
    expect(limits.change('addIndex')).toBe(false);
    expect(limits.change('addColumn')).toBe(true);
    expect(limits.operation('createSchema')).toBe(false);
    expect(limits.operation('dropObject')).toBe(true);
    for (const field of ['type', 'nullable', 'default', 'autoIncrement', 'collation'] as const)
      expect(limits.field(field), field).toBe(false);
    expect(limits.field('comment')).toBe(true);
    expect(limits.field('name')).toBe(true);
    expect(structureLimits({ ...CLICKHOUSE_LISTS, structureChanges: ['addColumn'] }).field('name')).toBe(
      false,
    );
    expect(structureLimits({ structureChanges: ['addColumn'] }).field('comment')).toBe(false);
  });
});

describe('the structure editor on an engine with lists', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  async function openCustomers(lists: Partial<DriverCapabilities> | null): Promise<TestApp> {
    app = await mountStructure(CONNECTION_IDS.localSqlite);
    const connections = useConnectionsStore();
    const info = connections.infos[CONNECTION_IDS.localSqlite]!;
    // A schema-capable engine, so the schema dialog's own condition holds; with the lists, one without triggers too.
    const objectKinds = lists
      ? info.capabilities.objectKinds.filter((k) => k !== 'trigger')
      : info.capabilities.objectKinds;
    connections.opened({
      ...info,
      capabilities: { ...info.capabilities, schemas: true, objectKinds, ...lists },
    });
    await openStructure(app, await findRef(app, CONNECTION_IDS.localSqlite, 'customers'));
    await showSection('columns');
    return app;
  }

  const disabled = (id: string): boolean => {
    const el = byTestId(id);
    if (!el) throw new Error(`No ${id}`);
    return el.hasAttribute('disabled') || el.getAttribute('data-disabled') !== null;
  };

  it('hides the sections, the key toggle and the schema dialog the engine doesn’t list', async () => {
    const a = await openCustomers(CLICKHOUSE_LISTS);
    for (const section of ['indexes', 'foreignKeys', 'constraints', 'triggers'])
      expect(byTestId(`structure.section.${section}`), section).toBeNull();
    for (const section of ['columns', 'ddl', 'info'])
      expect(byTestId(`structure.section.${section}`), section).not.toBeNull();
    expect(byTestId('structure.column.phone.pk')).toBeNull();
    expect(a.shell.commands.enabled('structure.createSchema')).toBe(false);
  });

  it('disables an existing column’s type, nullable, default, auto-increment and collation, with the hint', async () => {
    await openCustomers(CLICKHOUSE_LISTS);
    for (const field of ['type.base', 'nullable', 'default.kind', 'autoIncrement', 'collation'])
      expect(disabled(`structure.column.phone.${field}`), field).toBe(true);
    for (const field of ['type', 'nullable', 'default', 'autoIncrement', 'collation'])
      expect(byTestId(`structure.column.phone.${field}`)?.getAttribute('title'), field).toBe(HINT);
    expect(disabled('structure.column.phone.comment')).toBe(false);
    expect(disabled('structure.column.phone.name')).toBe(false);
  });

  it('keeps every field of a new column', async () => {
    await openCustomers(CLICKHOUSE_LISTS);
    await click('structure.columns.add');
    for (const field of ['name', 'type.base', 'nullable', 'default.kind', 'comment'])
      expect(disabled(`structure.column.new1.${field}`), field).toBe(false);
  });

  it('shows everything as before without the lists', async () => {
    const a = await openCustomers(null);
    for (const section of ['indexes', 'foreignKeys', 'constraints', 'triggers'])
      expect(byTestId(`structure.section.${section}`), section).not.toBeNull();
    expect(byTestId('structure.column.phone.pk')).not.toBeNull();
    expect(disabled('structure.column.phone.type.base')).toBe(false);
    expect(byTestId('structure.column.phone.type')?.getAttribute('title')).toBeNull();
    expect(a.shell.commands.enabled('structure.createSchema')).toBe(true);
  });
});
