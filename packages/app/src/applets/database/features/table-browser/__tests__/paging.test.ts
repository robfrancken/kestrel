import { afterEach, describe, expect, it } from 'vitest';

import { defineFeature } from '#app/shell/types';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  eventually,
  mountTable,
  openTable,
  settle,
  sqliteRef,
  text,
  waitFor,
  type TestApp,
} from './helpers';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// The table tab (WP 2.2 items 1–3, DATA-2, DATA-3): opening, paging, sorting, the status line and the toolbar.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('tableBrowser.open', () => {
  it('opens a table tab, and the same table again brings that tab back', async () => {
    app = await mountTable();
    await openTable(app, sqliteRef('orders'));
    const tab = app.shell.workspace.activeTab;
    expect(tab?.type).toBe('table');
    expect(tab?.title).toBe('orders');
    expect(tab?.payload).toMatchObject({ ref: sqliteRef('orders'), filters: null, sort: [], page: 0 });
    await openTable(app, sqliteRef('customers'));
    await openTable(app, sqliteRef('orders'));
    expect(app.shell.workspace.activeTab?.id).toBe(tab?.id);
    expect(app.shell.workspace.tabs.filter((t) => t.type === 'table')).toHaveLength(2);
  });

  it('opens another tab with newTab, and applies filters it is given', async () => {
    app = await mountTable();
    await openTable(app, sqliteRef('orders'));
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
          value: 7,
        },
      ],
    };
    const controller = await openTable(app, sqliteRef('orders'), { newTab: true, filters });
    expect(app.shell.workspace.tabs.filter((t) => t.type === 'table')).toHaveLength(2);
    expect(controller.result.value?.rowCount).toBe(1);
    expect(controller.sql.value).toContain('WHERE');
  });
});

describe('paging', () => {
  it('pages with table.page at grid.pageSize and closes the previous page', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('orders'));
    const first = controller.result.value;
    expect(first?.rowCount).toBe(1000);
    expect(text('tableBrowser.status.range')).toBe('Rows 1–1,000');
    expect(text('tableBrowser.pager.position')).toContain('Page 1 of 2');
    await click('tableBrowser.pager.next');
    await eventually(() => expect(controller.page.value).toBe(1));
    await eventually(() => expect(controller.result.value?.resultId).not.toBe(first?.resultId));
    expect(text('tableBrowser.status.range')).toBe('Rows 1,001–2,000');
    expect(controller.sql.value).toMatch(/OFFSET 1000/);
    await expect(
      app.shell.core.client.results.info({ resultId: first?.resultId ?? '' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    // On the page the estimate calls the last, the tab counts exactly to know whether more pages follow.
    await eventually(() => expect(inert('tableBrowser.pager.next')).toBe(true));
    expect(controller.count.value).toEqual({ count: 2000, exact: true });
    await click('tableBrowser.pager.first');
    await eventually(() => expect(controller.page.value).toBe(0));
    expect(inert('tableBrowser.pager.previous')).toBe(true);
    await click('tableBrowser.pager.last');
    await eventually(() => expect(controller.page.value).toBe(1));
    await click('tableBrowser.pager.previous');
    await eventually(() => expect(controller.page.value).toBe(0));
    expect(app.shell.workspace.activeTab?.payload).toMatchObject({ page: 0 });
  });

  it('says why the page buttons are disabled, and the reasons follow the page', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('orders'));
    const reason = (id: string): string | null => reasonOf(`tableBrowser.pager.${id}`);
    expect(reason('first')).toBe('Already on the first page');
    expect(reason('previous')).toBe('Already on the first page');
    expect(reason('next')).toBeNull();
    expect(byTestId('tableBrowser.pager.next')?.getAttribute('title')).toBe('Next page');
    await click('tableBrowser.pager.next');
    await eventually(() => expect(controller.page.value).toBe(1));
    await eventually(() => expect(reason('last')).toBe('Already on the last page'));
    expect(reason('next')).toBe('Already on the last page');
    expect(reason('first')).toBeNull();
    expect(inert('tableBrowser.pager.first')).toBe(false);
  });

  it('keeps a page button that is off focusable and inert, and announces why (disabledReason)', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('orders'));
    const previous = byTestId('tableBrowser.pager.previous') as HTMLButtonElement;
    expect(previous.hasAttribute('disabled')).toBe(false);
    expect(previous.getAttribute('aria-disabled')).toBe('true');
    previous.focus();
    expect(document.activeElement).toBe(previous);
    previous.click();
    previous.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    previous.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    await settle();
    expect(controller.page.value).toBe(0);
    expect(reasonOf('tableBrowser.pager.previous')).toBe('Already on the first page');
  });

  it('jumps to a page and changes the page size', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('orders'));
    await controller.setPageSize(100);
    await eventually(() => expect(controller.result.value?.rowCount).toBe(100));
    expect(text('tableBrowser.pager.position')).toContain('of 20');
    const jump = (await waitFor('tableBrowser.pager.jump')) as HTMLInputElement;
    jump.value = '5';
    jump.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    jump.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await eventually(() => expect(controller.page.value).toBe(4));
    expect(text('tableBrowser.status.range')).toBe('Rows 401–500');
    expect(app.shell.workspace.activeTab?.payload).toMatchObject({ pageSize: 100, page: 4 });
    expect(byTestId('tableBrowser.pager.size')).not.toBeNull();
  });

  it('uses createResultRowSource over the page result', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('customers'));
    const source = controller.source.value;
    expect(source?.rowCount.value).toBe(500);
    await source?.ensureRange(0, 10);
    expect(source?.getRow(0)?.[0]).toBe(1);
  });
});

describe('sorting', () => {
  it('re-queries with the sort from the header, single and multi-column', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('customers'));
    await controller.setSort([{ column: 'id', direction: 'desc' }]);
    await eventually(() => expect(controller.sql.value).toMatch(/ORDER BY "id" DESC/));
    await controller.source.value?.ensureRange(0, 5);
    expect(controller.source.value?.getRow(0)?.[0]).toBe(500);
    await controller.setSort([
      { column: 'country_code', direction: 'asc' },
      { column: 'id', direction: 'desc' },
    ]);
    await eventually(() => expect(controller.sql.value).toMatch(/ORDER BY "country_code" ASC, "id" DESC/));
    expect(app.shell.workspace.activeTab?.payload).toMatchObject({
      sort: [
        { column: 'country_code', direction: 'asc' },
        { column: 'id', direction: 'desc' },
      ],
      page: 0,
    });
  });
});

describe('status line', () => {
  it('shows an estimated count, counts exactly on demand, the elapsed time and the SQL', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('orders'));
    await eventually(() => expect(text('tableBrowser.status.count')).toBe('About 2,000 rows'));
    await click('tableBrowser.status.countExactly');
    await eventually(() => expect(text('tableBrowser.status.count')).toBe('2,000 rows'));
    expect(text('tableBrowser.status.elapsed')).toMatch(/\d+ ms|\d+\.\d s/);
    expect(byTestId('tableBrowser.status.sql')?.getAttribute('title')).toBe(controller.sql.value);
    expect(controller.sql.value).toMatch(/^SELECT/);
  });
});

describe('counts from a short page', () => {
  it('knows the exact total when a page comes back short, whatever the estimate said', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('orders'));
    await controller.quickFilter('id', 'lte', 10);
    await eventually(() => expect(text('tableBrowser.status.count')).toBe('10 rows'));
    expect(text('tableBrowser.pager.position')).toBe('Page 1 of 1');
    expect(byTestId('tableBrowser.status.countExactly')).toBeNull();
  });
});

describe('review fixes', () => {
  it('counts exactly when a page past the end comes back empty', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('orders'));
    await controller.setPage(5);
    await eventually(() => expect(controller.count.value).toEqual({ count: 2000, exact: true }));
  });

  it('sorts a view afresh after its base table changed', async () => {
    app = await mountTable();
    const core = app.shell.core.client;
    const view = sqliteRef('active_products', 'view');
    const sort = [{ column: 'id', direction: 'desc' as const }];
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
          operator: 'gte' as const,
          value: 0,
        },
      ],
    };
    const before = await core.table.count({ ref: view, filters, mode: 'exact' });
    const first = await core.table.page({ ref: view, filters: null, sort, offset: 0, limit: 5 });
    const id = first.rows[0]?.[0] ?? null;
    const products = sqliteRef('products');
    const preview = await core.edits.preview({ ref: products, changes: [{ op: 'delete', key: { id } }] });
    await core.edits.commit({
      ref: products,
      changes: [{ op: 'delete', key: { id } }],
      ...(preview.confirmation ? { confirmationToken: preview.confirmation.token } : {}),
    });
    const after = await core.table.count({ ref: view, filters, mode: 'exact' });
    expect(after.count).toBe(before.count - 1);
  });
});

describe('toolbar', () => {
  const toolbarFeature = defineFeature({
    id: 'toolbar-fixture',
    commands: [
      { id: 'structure.open', title: 'fixture.hello', run: () => undefined },
      { id: 'transfer.export', title: 'fixture.openNote', run: () => undefined },
    ],
    menus: [{ menu: 'tableToolbar', command: 'transfer.export', args: (ctx) => ({ ref: ctx.target?.ref }) }],
  });

  it('has its buttons, the Structure button and the tableToolbar contributions', async () => {
    app = await mountTable({ features: [{ feature: toolbarFeature, applet: 'database' }] });
    await openTable(app, sqliteRef('orders'));
    for (const id of ['refresh', 'filters', 'columns', 'addRow', 'duplicate', 'delete'])
      expect(byTestId(`tableBrowser.toolbar.${id}`), id).not.toBeNull();
    expect(byTestId('tableBrowser.toolbar.pending')).toBeNull();
    // UI-15: Structure is the header's Data / Structure switch; the contributions sit in its ··· menu (UI-4b).
    expect(byTestId('tableBrowser.header.view.structure')).not.toBeNull();
    await click('tableBrowser.header.more');
    await waitFor('tableBrowser.toolbar.contribution.transfer.export');
  });

  // #79: the contributions see the applied filters and sort, as plain data that can cross the message port.
  it("gives the contributions the table's filters and sort", async () => {
    const seen: unknown[] = [];
    const capture = defineFeature({
      id: 'capture-fixture',
      commands: [{ id: 'transfer.export', title: 'fixture.openNote', run: () => undefined }],
      menus: [
        {
          menu: 'tableToolbar',
          command: 'transfer.export',
          args: (ctx) => void seen.push(ctx.target),
        },
      ],
    });
    app = await mountTable({ features: [{ feature: capture, applet: 'database' }] });
    const controller = await openTable(app, sqliteRef('orders'));
    await controller.quickFilter('id', 'lte', 10);
    await controller.setSort([{ column: 'id', direction: 'desc' }]);
    await settle();
    const target = seen.at(-1) as { filters?: unknown; sort?: unknown };
    expect(target.filters).toMatchObject({ type: 'group' });
    expect(target.sort).toEqual([{ column: 'id', direction: 'desc' }]);
    expect(() => structuredClone(target)).not.toThrow();
  });

  it('hides Structure when structure.open is missing', async () => {
    app = await mountTable();
    await openTable(app, sqliteRef('orders'));
    expect(byTestId('tableBrowser.header.more')).toBeNull();
    expect(byTestId('tableBrowser.header.view')).toBeNull();
  });

  it('refreshes the page', async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('orders'));
    const before = controller.result.value?.resultId;
    await click('tableBrowser.toolbar.refresh');
    await eventually(() => expect(controller.result.value?.resultId).not.toBe(before));
  });

  it("a page that fails says to check the user's access and the filters, not to fix a statement", async () => {
    app = await mountTable();
    const controller = await openTable(app, sqliteRef('orders'));
    const failed = {
      code: 'QUERY_ERROR',
      message: 'permission denied for table orders',
      retryable: false,
    } as const;
    controller.error.value = failed;
    await settle();
    expect(text('shared.errorBlock')).toContain(
      "Check that this connection's user may read the table, then refresh.",
    );
    expect(text('shared.errorBlock')).not.toContain('Fix the statement');
    await controller.setFilters({
      type: 'group',
      id: 'root',
      enabled: true,
      op: 'and',
      items: [{ type: 'condition', id: 'a', enabled: true, column: 'id', operator: 'lte', value: 20 }],
    });
    controller.error.value = failed;
    await settle();
    expect(text('shared.errorBlock')).toContain('Check the filters, and that');
    // A hint from the core stays.
    controller.error.value = { ...failed, hint: 'Quote the column name.' };
    await settle();
    expect(text('shared.errorBlock')).toContain('Quote the column name.');
  });
});

describe('a million rows', () => {
  it('opens big_events with an estimated count and page navigation', async () => {
    app = await mountTable({ scenario: 'huge', connectionId: CONNECTION_IDS.prodEu });
    const controller = await openTable(app, {
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      schema: 'public',
      name: 'big_events',
      kind: 'table',
    });
    expect(controller.result.value?.rowCount).toBe(1000);
    await eventually(() => expect(text('tableBrowser.status.count')).toBe('About 1,000,000 rows'));
    expect(text('tableBrowser.pager.position')).toContain('of 1,000');
    await controller.setPage(3);
    await eventually(() => expect(controller.sql.value).toMatch(/OFFSET 3000/), 10_000);
    expect(text('tableBrowser.status.sql')).toBe(controller.sql.value);
    // Sorting and filtering a million generated rows is covered in the browser flow
    // (test/browser/table-browser.spec.ts): it takes seconds, and would starve the parallel unit run.
  });
});
