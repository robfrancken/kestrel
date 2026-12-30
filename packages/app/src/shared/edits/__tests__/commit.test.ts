import type { CellValue, ConfirmationRequired, ObjectRef } from '@suite/contracts';
import { CONNECTION_IDS, createMockCoreClient } from '@suite/mock-core/testing';
import type { CoreClient } from '@suite/rpc';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import { createI18n } from 'vue-i18n';

import en from '#app/shell/locales/en.json';
import type { ExecutionConfirmService, ServiceRegistry } from '#app/shell/types';
import { createEditCommit } from '../commit';
import ReviewDialog from '../ReviewDialog.vue';
import { createEditStore, type EditColumn } from '../store';

// Review and commit (WP 2.2 item 6, spec 02 §5.13): preview → the exact statements; commit sends the preview's token,
// with executionConfirm first only when the connection name must be typed; results map back to rows.

const REF: ObjectRef = {
  connectionId: CONNECTION_IDS.localSqlite,
  database: 'main',
  schema: null,
  name: 'countries',
  kind: 'table',
};
const COLUMNS: EditColumn[] = [
  { key: 'code', name: 'code', kind: 'text', nullable: false },
  { key: 'name', name: 'name', kind: 'text', nullable: false },
];

async function openCountries(): Promise<{ core: CoreClient; rows: CellValue[][] }> {
  const core = createMockCoreClient();
  await core.connections.open({ id: REF.connectionId });
  const page = await core.table.page({ ref: REF, filters: null, sort: [], offset: 0, limit: 10 });
  return { core, rows: page.rows };
}

function services(
  confirm: ExecutionConfirmService['confirm'] = () => Promise.resolve(true),
): ServiceRegistry {
  return {
    register: () => undefined,
    get: ((id: string) => (id === 'executionConfirm' ? { confirm } : null)) as ServiceRegistry['get'],
  };
}

const CONFIRMATION: ConfirmationRequired = {
  status: 'needsConfirmation',
  token: 'tok-1',
  level: 'confirmWrites',
  environment: 'production',
  connectionName: 'prod-eu',
  statements: [],
  requireTypedName: false,
};

function fakeCore(confirmation: ConfirmationRequired | null): {
  core: CoreClient;
  preview: ReturnType<typeof vi.fn>;
  commit: ReturnType<typeof vi.fn>;
} {
  const preview = vi.fn(() =>
    Promise.resolve({ statements: ['UPDATE t SET a = 1 WHERE id = 1'], confirmation }),
  );
  const commit = vi.fn(() =>
    Promise.resolve({ status: 'applied' as const, results: [{ index: 0, rowsAffected: 1, row: null }] }),
  );
  return { core: { edits: { preview, commit } } as unknown as CoreClient, preview, commit };
}

const ROWS: CellValue[][] = [['AA', 'Old']];
const storeOver = (rows: CellValue[][]) =>
  createEditStore({ columns: () => COLUMNS, rowCount: () => rows.length, row: (i) => rows[i] });

describe('createEditCommit', () => {
  it('previews the exact statements of the staged changes', async () => {
    const { core, rows } = await openCountries();
    const store = storeOver(rows);
    store.edit(0, 'name', 'Renamed');
    const session = createEditCommit({ core, services: services() }, store, () => ({
      ref: REF,
      keyColumns: ['code'],
    }));
    const review = await session.preview();
    expect(review.changes).toEqual([{ op: 'update', key: { code: rows[0]?.[0] }, set: { name: 'Renamed' } }]);
    expect(review.statements).toHaveLength(1);
    expect(review.statements[0]).toMatch(/^UPDATE/);
    expect(review.statements[0]).toContain("'Renamed'");
  });

  it('commits with the preview token, maps returned rows and inserted keys, and clears the staged state', async () => {
    const { core, rows } = await openCountries();
    const store = storeOver(rows);
    store.edit(0, 'name', 'Renamed');
    store.insert({ code: 'ZZ', name: 'Zedland' });
    const session = createEditCommit({ core, services: services() }, store, () => ({
      ref: REF,
      keyColumns: ['code'],
    }));
    await session.preview();
    const outcome = await session.commit();
    expect(outcome.status).toBe('applied');
    if (outcome.status !== 'applied') return;
    expect(outcome.updated).toEqual([{ row: 0, values: { code: rows[0]?.[0], name: 'Renamed' } }]);
    expect(outcome.inserted).toEqual([
      { id: 'new-1', key: { code: 'ZZ' }, values: { code: 'ZZ', name: 'Zedland' } },
    ]);
    expect(store.hasChanges()).toBe(false);
    const again = await core.table.page({ ref: REF, filters: null, sort: [], offset: 0, limit: 1 });
    expect(again.rows[0]?.[1]).toBe('Renamed');
  });

  it('sends confirmation.token straight to commit when no typed name is needed', async () => {
    const { core, commit } = fakeCore(CONFIRMATION);
    const confirm = vi.fn(() => Promise.resolve(true));
    const store = storeOver(ROWS);
    store.edit(0, 'name', 'x');
    const session = createEditCommit({ core, services: services(confirm) }, store, () => ({
      ref: REF,
      keyColumns: ['code'],
    }));
    await session.preview();
    await session.commit();
    expect(confirm).not.toHaveBeenCalled();
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ confirmationToken: 'tok-1' }));
  });

  it('runs executionConfirm first when the name must be typed, and stops if it is cancelled', async () => {
    const { core, commit } = fakeCore({ ...CONFIRMATION, requireTypedName: true });
    const confirm = vi.fn(() => Promise.resolve(false));
    const store = storeOver(ROWS);
    store.deleteRows([0]);
    const session = createEditCommit({ core, services: services(confirm) }, store, () => ({
      ref: REF,
      keyColumns: ['code'],
    }));
    await session.preview();
    expect(await session.commit()).toEqual({ status: 'cancelled' });
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ token: 'tok-1', origin: 'grid' }));
    expect(commit).not.toHaveBeenCalled();
    expect(store.hasChanges()).toBe(true);
  });

  it('refuses to commit changes made after the preview', async () => {
    const { core, commit } = fakeCore(null);
    const store = storeOver(ROWS);
    store.edit(0, 'name', 'x');
    const session = createEditCommit({ core, services: services() }, store, () => ({
      ref: REF,
      keyColumns: ['code'],
    }));
    await session.preview();
    store.edit(0, 'name', 'y');
    expect(await session.commit()).toEqual({ status: 'stale' });
    expect(commit).not.toHaveBeenCalled();
  });

  it('keeps the staged state when the commit fails', async () => {
    const { core, commit } = fakeCore(null);
    commit.mockRejectedValueOnce({ code: 'QUERY_ERROR', message: 'duplicate key', retryable: false });
    const store = storeOver(ROWS);
    store.edit(0, 'name', 'x');
    const session = createEditCommit({ core, services: services() }, store, () => ({
      ref: REF,
      keyColumns: ['code'],
    }));
    await session.preview();
    const outcome = await session.commit();
    expect(outcome).toEqual({
      status: 'failed',
      error: { code: 'QUERY_ERROR', message: 'duplicate key', retryable: false },
    });
    expect(store.staged(0, 'name')).toBe('x');
  });
});

describe('ReviewDialog', () => {
  // Its punctuation (", ", "→") is the shell's.
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } });
  const labels = {
    title: 'Review changes',
    description: 'These statements run in one transaction.',
    commit: 'Commit 1 change',
    discard: 'Discard',
    cancel: 'Cancel',
    warnings: 'Warnings',
    loading: 'Loading',
  };

  it('shows the statements in a read-only SQL editor, an error, and emits its actions', async () => {
    const commitSpy = vi.fn<() => void>();
    const discardSpy = vi.fn<() => void>();
    const wrapper = mount(
      defineComponent({
        setup: () => () =>
          h(ReviewDialog, {
            open: true,
            statements: ['UPDATE "countries" SET "name" = \'x\' WHERE "code" = \'AA\';'],
            warnings: ['name is required'],
            error: { code: 'QUERY_ERROR', message: 'boom', retryable: false },
            dialect: 'sqlite',
            labels,
            onCommit: commitSpy,
            onDiscard: discardSpy,
          }),
      }),
      {
        attachTo: document.body,
        global: {
          plugins: [i18n],
          stubs: {
            ErrorBlock: {
              props: ['error'],
              template: '<pre data-testid="shared.errorBlock">{{ error.message }}</pre>',
            },
          },
        },
      },
    );
    await nextTick();
    // SqlEditor loads CodeMirror lazily.
    for (let i = 0; i < 200 && !document.querySelector('[data-testid="edits.review.sql"] .cm-content'); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    const sql = document.querySelector('[data-testid="edits.review.sql"]');
    expect(sql?.textContent).toContain('UPDATE "countries"');
    expect(sql?.querySelector('[contenteditable="true"]')).toBeNull();
    expect(document.querySelector('[data-testid="edits.review.warnings"]')?.textContent).toContain(
      'name is required',
    );
    expect(document.querySelector('[data-testid="shared.errorBlock"]')?.textContent).toContain('boom');
    (document.querySelector('[data-testid="edits.review.commit"]') as HTMLElement).click();
    (document.querySelector('[data-testid="edits.review.discard"]') as HTMLElement).click();
    expect(commitSpy).toHaveBeenCalled();
    expect(discardSpy).toHaveBeenCalled();
    wrapper.unmount();
  });

  it('lists the changes in words and folds the SQL behind "Show the SQL that runs" (board NebReview)', async () => {
    const wrapper = mount(
      defineComponent({
        setup: () => () =>
          h(ReviewDialog, {
            open: true,
            statements: ['UPDATE "orders" SET "status" = \'shipped\' WHERE "id" = 10482;'],
            changes: [
              { op: 'update', key: '10482', cells: [{ column: 'status', before: 'paid', after: 'shipped' }] },
              { op: 'update', key: '10480', cells: [{ column: 'total', before: '5', after: null }] },
              {
                op: 'update',
                key: '10478',
                cells: [
                  { column: 'status', before: 'paid', after: 'shipped' },
                  { column: 'total', before: '5', after: '6' },
                ],
              },
              { op: 'insert', key: '', cells: [{ column: 'status', before: null, after: 'new' }] },
              { op: 'delete', key: '10479', cells: [] },
            ],
            dialect: 'sqlite',
            labels: {
              ...labels,
              showSql: 'Show the SQL that runs',
              inserted: 'New row',
              deleted: 'Deleted',
              defaultValue: 'default',
              place: { database: 'staging-shop', environment: 'staging' },
            },
          }),
      }),
      { attachTo: document.body, global: { plugins: [i18n] } },
    );
    await nextTick();
    // UI-21: the title over one line for the database and its environment, then the three counts in words (calm-UI
    // pass 10: no tile, chips or count boxes).
    expect(document.querySelector('[data-testid="edits.review.database"]')?.textContent).toBe('staging-shop');
    expect(document.querySelector('[data-testid="shared.environmentBadge.staging"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="edits.review"] [data-slot="icon-tile"]')).toBeNull();
    expect(document.querySelector('[data-testid="edits.review"] [data-slot="chip"]')).toBeNull();
    const count = (id: string): string =>
      document
        .querySelector(`[data-testid="edits.review.count.${id}"]`)
        ?.textContent?.replace(/\s+/g, ' ')
        .trim() ?? '';
    expect([count('update'), count('insert'), count('delete')]).toEqual([
      '3 updated',
      '1 added',
      '1 deleted',
    ]);
    const rows = [...document.querySelectorAll('[data-testid="edits.review.change"]')].map((li) =>
      [...li.children]
        .map((part) => part.textContent)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
    );
    expect(rows).toEqual([
      '#10482 status paid → shipped',
      '#10480 total 5 → default',
      '#10478 status paid → shipped, total 5 → 6',
      'New row status new',
      '#10479 Deleted',
    ]);
    // The value before is struck through, as a deletion.
    expect(document.querySelector('[data-testid="edits.review.change"] del')?.textContent).toBe('paid');
    expect(document.querySelector('[data-testid="edits.review.sql"]')).toBeNull();
    const toggle = document.querySelector<HTMLElement>('[data-testid="edits.review.sqlFold.toggle"]');
    expect(toggle?.textContent).toContain('Show the SQL that runs');
    expect(document.querySelector('[data-testid="edits.review.statements"]')?.textContent?.trim()).toBe(
      '1 statement',
    );
    toggle?.click();
    await nextTick();
    for (let i = 0; i < 200 && !document.querySelector('[data-testid="edits.review.sql"] .cm-content'); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(document.querySelector('[data-testid="edits.review.sql"]')?.textContent).toContain(
      'UPDATE "orders"',
    );
    wrapper.unmount();
  });
});
