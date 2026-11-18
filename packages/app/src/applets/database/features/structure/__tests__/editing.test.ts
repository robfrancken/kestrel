import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  CONNECTION_IDS,
  detectAsCockroachdb,
  findRef,
  mountStructure,
  openEngine,
  openStructure,
  select,
  settle,
  showSection,
  type,
  type TestApp,
} from './helpers';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// WP 2.4 item 2: form edits become staged changes, highlighted with a non-colour marker, each with its own undo,
// plus "discard all"; the type picker, the default editor, the key toggle and column reordering.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const pending = (): string[] =>
  [...document.querySelectorAll('[data-testid="structure.pending.item"]')].map(
    (item) => item.getAttribute('data-change-kind') ?? '',
  );

async function openTable(connectionId: string, name: string): Promise<TestApp> {
  app = await mountStructure(connectionId);
  await openStructure(app, await findRef(app, connectionId, name));
  await showSection('columns');
  return app;
}

describe('closing the window or quitting with staged changes (hunt 5 F11, F12)', () => {
  const closing = async (reason: 'window' | 'quit') => {
    const tab = app!.shell.workspace.tabs.find((t) => t.type === 'structure');
    return app!.shell.registry.tabTypes.get('structure')?.closing?.(tab!, reason) ?? null;
  };

  it('asks nothing without staged changes, and asks as closing the tab does with them', async () => {
    await openTable(CONNECTION_IDS.localSqlite, 'customers');
    expect(await closing('window')).toBeNull();
    expect(await closing('quit')).toBeNull();
    await type('structure.column.phone.comment', 'Mobile number');
    const forQuit = await closing('quit');
    expect(forQuit).not.toBeNull();
    const kept = forQuit!();
    await click('shell.dialog.cancel');
    expect(await kept).toBe(false);
    const forWindow = await closing('window');
    const discarded = forWindow!();
    await click('shell.dialog.confirm');
    expect(await discarded).toBe(true);
  });
});

describe('editing', () => {
  it('starts with no changes: Done instead of Review (UI-15)', async () => {
    await openTable(CONNECTION_IDS.localSqlite, 'customers');
    expect(pending()).toEqual([]);
    expect(byTestId('structure.toolbar.review')).toBeNull();
    expect(byTestId('structure.toolbar.done')).not.toBeNull();
    // Re-rendering a section doesn't stage anything.
    await showSection('indexes');
    await showSection('columns');
    expect(pending()).toEqual([]);
  });

  it('shows Review and Undo changes, enabled, once a change is staged', async () => {
    await openTable(CONNECTION_IDS.localSqlite, 'customers');
    const reason = (id: string): string | null => reasonOf(`structure.toolbar.${id}`);
    expect(byTestId('structure.toolbar.discard')).toBeNull();
    await type('structure.column.phone.comment', 'Mobile number');
    expect(reason('review')).toBeNull();
    expect(reason('discard')).toBeNull();
    expect(inert('structure.toolbar.review')).toBe(false);
  });

  it('says why a new column can’t move further, and drops the reason once it can', async () => {
    await openTable(CONNECTION_IDS.stagingShop, 'customers');
    await click('structure.columns.add');
    const reason = (id: string): string | null => reasonOf(`structure.column.new1.${id}`);
    expect(reason('down')).toBe('Already the last column');
    expect(inert('structure.column.new1.down')).toBe(true);
    expect(reason('up')).toBeNull();
    expect(byTestId('structure.column.new1.up')?.getAttribute('title')).toBe('Move column up');
    await click('structure.column.new1.up');
    expect(reason('down')).toBeNull();
    expect(inert('structure.column.new1.down')).toBe(false);
  });

  it('stages a rename and an alter, marks the row, and undoes one without the other', async () => {
    await openTable(CONNECTION_IDS.localSqlite, 'customers');
    await type('structure.column.phone.name', 'mobile');
    await type('structure.column.phone.comment', 'Mobile number');
    expect(pending()).toEqual(['renameColumn', 'alterColumn']);
    const row = byTestId('structure.column.phone');
    expect(row?.getAttribute('data-change')).toBe('changed');
    expect(byTestId('structure.column.phone.marker')?.textContent?.trim()).toBe('Changed');
    expect(byTestId('structure.toolbar.review')?.textContent).toContain('Review 2 changes');
    expect(inert('structure.toolbar.review')).toBe(false);

    await click('structure.pending.undo.0');
    expect(pending()).toEqual(['alterColumn']);
    expect((byTestId('structure.column.phone.name') as HTMLInputElement).value).toBe('phone');
    expect((byTestId('structure.column.phone.comment') as HTMLInputElement).value).toBe('Mobile number');
  });

  it('adds, drops and restores columns; discard all asks, then resets everything', async () => {
    const mounted = await openTable(CONNECTION_IDS.localSqlite, 'customers');
    await click('structure.columns.add');
    await type('structure.column.new1.name', 'nickname');
    await select('structure.column.new1.type.base', 'TEXT');
    await click('structure.column.phone.drop');
    expect(byTestId('structure.column.phone')?.getAttribute('data-change')).toBe('dropped');
    expect(byTestId('structure.column.new1')?.getAttribute('data-change')).toBe('added');
    expect(byTestId('structure.column.new1.marker')?.textContent?.trim()).toBe('Added');
    expect(pending()).toEqual(['dropColumn', 'addColumn']);

    await click('structure.column.phone.drop');
    expect(pending()).toEqual(['addColumn']);

    const confirm = vi.spyOn(mounted.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    expect(byTestId('structure.toolbar.discard')?.textContent?.trim()).toBe('Undo changes');
    await click('structure.toolbar.discard');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Discard 1 change', destructive: true }),
    );
    expect(pending()).toEqual(['addColumn']);
    confirm.mockResolvedValueOnce(true);
    await click('structure.toolbar.discard');
    expect(pending()).toEqual([]);
    expect(byTestId('structure.column.new1')).toBeNull();
  });

  it('toggles the primary key', async () => {
    await openTable(CONNECTION_IDS.localSqlite, 'customers');
    const pk = byTestId('structure.column.id.pk');
    expect(pk?.getAttribute('aria-pressed')).toBe('true');
    await click('structure.column.email.pk');
    expect(byTestId('structure.column.email.pk')?.getAttribute('aria-pressed')).toBe('true');
    expect(pending()).toEqual(['setPrimaryKey']);
    expect(byTestId('structure.pending')?.textContent).toContain('id, email');
  });

  it('edits defaults as none, NULL, literal or expression', async () => {
    await openTable(CONNECTION_IDS.localSqlite, 'customers');
    await select('structure.column.phone.default.kind', 'literal');
    await type('structure.column.phone.default.value', 'n/a');
    expect(pending()).toEqual(['alterColumn']);
    expect(byTestId('structure.pending')?.textContent).toContain("'n/a'");
    await select('structure.column.phone.default.kind', 'expression');
    await type('structure.column.phone.default.value', "upper('x')");
    expect(byTestId('structure.pending')?.textContent).toContain("upper('x')");
    await select('structure.column.phone.default.kind', 'null');
    expect(byTestId('structure.column.phone.default.value')).toBeNull();
    expect(byTestId('structure.pending')?.textContent).toContain('NULL');
  });

  it('lists schema.types in the type picker, with the right parameter inputs', async () => {
    await openTable(CONNECTION_IDS.prodEu, 'customers');
    const ref = await findRef(app as TestApp, CONNECTION_IDS.prodEu, 'customers');
    const types = await (app as TestApp).shell.featureContext.core.schema.types({
      connectionId: CONNECTION_IDS.prodEu,
      database: ref.database,
    });
    await click('structure.columns.add');
    const picker = byTestId('structure.column.new1.type.base') as HTMLSelectElement;
    const options = [...picker.querySelectorAll('option')].map((o) => o.value);
    for (const spec of types) expect(options).toContain(spec.name);
    expect(types.some((spec) => spec.userDefined)).toBe(true);
    expect(picker.querySelector('optgroup[data-testid="structure.typePicker.userDefined"]')).not.toBeNull();

    await select('structure.column.new1.type.base', 'varchar');
    expect((byTestId('structure.column.new1.type.length') as HTMLInputElement).value).toBe('255');
    expect(byTestId('structure.column.new1.type.precision')).toBeNull();
    await select('structure.column.new1.type.base', 'numeric');
    expect(byTestId('structure.column.new1.type.length')).toBeNull();
    await type('structure.column.new1.type.precision', '12');
    await type('structure.column.new1.type.scale', '2');
    await type('structure.column.new1.name', 'balance');
    expect(byTestId('structure.pending')?.textContent).toContain('numeric(12,2)');
    await select('structure.column.new1.type.base', 'text');
    expect(byTestId('structure.column.new1.type.precision')).toBeNull();
  });

  it('marks a type as changed only when it really changes', async () => {
    await openTable(CONNECTION_IDS.prodEu, 'customers');
    const email = byTestId('structure.column.email.type.base') as HTMLSelectElement;
    const original = email.value;
    await select('structure.column.email.type.base', 'text');
    expect(pending()).toEqual(['alterColumn']);
    await select('structure.column.email.type.base', original);
    const length = byTestId('structure.column.email.type.length') as HTMLInputElement | null;
    if (length) await type('structure.column.email.type.length', length.value);
    expect(pending()).toEqual([]);
  });

  it('offers column reordering only where the engine supports it', async () => {
    await openTable(CONNECTION_IDS.prodEu, 'customers');
    await click('structure.columns.add');
    expect(byTestId('structure.column.new1.drag')).toBeNull();
    expect(byTestId('structure.column.new1.up')).toBeNull();
    app?.unmount();
    app = null;

    await openTable(CONNECTION_IDS.stagingShop, 'customers');
    await click('structure.columns.add');
    await type('structure.column.new1.name', 'middle_name');
    await select('structure.column.new1.type.base', 'text');
    expect(byTestId('structure.column.new1.drag')?.getAttribute('draggable')).toBe('true');
    expect(byTestId('structure.pending')?.textContent).not.toContain('AFTER');
    // Keyboard: move it up twice, so it lands after the column two places above the end.
    await click('structure.column.new1.up');
    await click('structure.column.new1.up');
    const names = [...document.querySelectorAll('[data-testid^="structure.column."][data-change]')].map(
      (row) => row.getAttribute('data-testid'),
    );
    const at = names.indexOf('structure.column.new1');
    expect(at).toBe(names.length - 3);
    const before = names[at - 1]?.replace('structure.column.', '');
    expect(byTestId('structure.pending')?.textContent).toContain(`after ${before}`);

    // Dragging onto the first row puts it first.
    const handle = byTestId('structure.column.new1.drag') as HTMLElement;
    const first = document.querySelector('[data-testid^="structure.column."][data-change]') as HTMLElement;
    handle.dispatchEvent(new Event('dragstart', { bubbles: true }));
    first.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
    first.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    await settle();
    expect(byTestId('structure.pending')?.textContent).toContain('first');
  });

  // WP 5.6 (plan §2.9): Amazon Redshift has no indexes, so its objectKinds lack `index` and nothing offers to add one.
  it('offers no new index on an engine without indexes', async () => {
    app = await mountStructure(CONNECTION_IDS.localSqlite);
    const id = await openEngine(app, 'redshift');
    await openStructure(app, await findRef(app, id, 'orders'));
    await showSection('indexes');
    expect(byTestId('structure.indexes')).not.toBeNull();
    expect(byTestId('structure.indexes.add')).toBeNull();
  });

  // WP 5.6 (review of #456): CREATE INDEX CONCURRENTLY is PostgreSQL's own; CockroachDB builds every index online.
  it('offers CONCURRENTLY on PostgreSQL, not on a PostgreSQL connection detected as CockroachDB', async () => {
    await openTable(CONNECTION_IDS.prodEu, 'orders');
    await showSection('indexes');
    await click('structure.indexes.add');
    expect(byTestId('structure.index.new1.concurrently')).not.toBeNull();
    detectAsCockroachdb(CONNECTION_IDS.prodEu);
    await settle();
    expect(byTestId('structure.index.new1.concurrently')).toBeNull();
  });

  it('edits indexes, foreign keys (with pickers), checks, uniques and the comment', async () => {
    await openTable(CONNECTION_IDS.localSqlite, 'orders');
    await showSection('indexes');
    await click('structure.indexes.add');
    await type('structure.index.new1.name', 'orders_total_idx');
    await select('structure.index.new1.col.0.name', 'total');
    await select('structure.index.new1.col.0.order', 'desc');
    await click('structure.index.new1.unique');
    expect(pending()).toEqual(['addIndex']);

    await showSection('foreignKeys');
    await click('structure.foreignKeys.add');
    await select('structure.foreignKey.new1.table', 'customers');
    await select('structure.foreignKey.new1.col.0.local', 'customer_id');
    await select('structure.foreignKey.new1.col.0.referenced', 'id');
    await select('structure.foreignKey.new1.onDelete', 'cascade');
    expect(pending()).toEqual(['addIndex', 'addForeignKey']);
    const existing = document.querySelector('[data-testid^="structure.foreignKey."][data-change]');
    const fkId = existing?.getAttribute('data-testid') ?? '';
    await click(`${fkId}.drop`);
    expect(pending()).toEqual(['dropForeignKey', 'addIndex', 'addForeignKey']);

    await showSection('constraints');
    await click('structure.constraints.addCheck');
    await type('structure.check.new1.expression', 'total < 1000000');
    await click('structure.constraints.addUnique');
    await select('structure.unique.new1.col.0', 'customer_id');
    expect(pending()).toEqual(['dropForeignKey', 'addUnique', 'addCheck', 'addIndex', 'addForeignKey']);

    await showSection('info');
    await type('structure.info.commentInput', 'All orders');
    expect(pending()).toContain('setComment');

    // Undo the foreign-key drop alone.
    const items = [...document.querySelectorAll('[data-testid="structure.pending.item"]')];
    const dropAt = items.findIndex((item) => item.getAttribute('data-change-kind') === 'dropForeignKey');
    await click(`structure.pending.undo.${dropAt}`);
    expect(pending()).toEqual(['addUnique', 'addCheck', 'addIndex', 'addForeignKey', 'setComment']);
  });

  it('keeps generated and view columns read-only', async () => {
    app = await mountStructure(CONNECTION_IDS.localSqlite);
    await openStructure(app, await findRef(app, CONNECTION_IDS.localSqlite, 'active_products'));
    expect(byTestId('structure.edit')).toBeNull();
    expect(byTestId('structure.columns.add')).toBeNull();
    expect(document.querySelector('[data-testid="structure.overview"] input')).toBeNull();
  });
});

describe('closing', () => {
  it('asks before closing a tab with staged changes', async () => {
    await openTable(CONNECTION_IDS.localSqlite, 'customers');
    await type('structure.column.phone.comment', 'x');
    const tab = (app as TestApp).shell.tabs.active();
    const closing = (app as TestApp).shell.tabs.close(tab?.id ?? '');
    await settle();
    expect(byTestId('shell.dialog')?.textContent).toContain('pending changes');
    await click('shell.dialog.cancel');
    expect(await closing).toBe(false);
  });
});
