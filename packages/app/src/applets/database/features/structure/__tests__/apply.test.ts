import { suiteError, type ConfirmationRequired, type StructureOperation } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FeatureContext } from '../../../../../shell/types';
import { createStructureApply } from '../composables/apply';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  eventually,
  findRef,
  mountStructure,
  openStructure,
  select,
  settle,
  showSection,
  type,
  waitFor,
  waitForEditorText,
  type TestApp,
} from './helpers';

// WP 2.4 item 3 (review focus 2 and 3): what you review is what runs. Apply always sends the preview's token, runs
// executionConfirm first when the preview needs the typed name, refuses an operation that changed after the
// preview, and explains a partial failure.

vi.setConfig({ testTimeout: 60_000 });

const REF = {
  connectionId: 'c1',
  database: 'shop',
  schema: 'public',
  name: 'orders',
  kind: 'table' as const,
};
const OP: StructureOperation = {
  kind: 'alterTable',
  ref: REF,
  changes: [{ kind: 'setComment', comment: 'x' }],
};

function confirmation(requireTypedName: boolean): ConfirmationRequired {
  return {
    status: 'needsConfirmation',
    token: 'token-1',
    level: 'confirmWrites',
    environment: 'production',
    connectionName: 'prod-eu',
    statements: [],
    requireTypedName,
  };
}

function fakeFeature(options: {
  confirmation?: ConfirmationRequired | null;
  apply?: () => Promise<unknown>;
  confirmed?: boolean;
}) {
  const preview = vi.fn(() =>
    Promise.resolve({
      statements: ['COMMENT ON TABLE orders IS x', 'SELECT 1', 'SELECT 2', 'SELECT 3', 'SELECT 4'],
      warnings: [],
      transactional: false,
      confirmation: options.confirmation ?? null,
    }),
  );
  const apply = vi.fn(options.apply ?? (() => Promise.resolve({ status: 'applied', executed: 5 })));
  const confirm = vi.fn(() => Promise.resolve(options.confirmed ?? true));
  const feature = {
    core: { structure: { preview, apply } },
    services: { get: () => ({ confirm }) },
  } as unknown as FeatureContext;
  return { feature, preview, apply, confirm };
}

describe('createStructureApply', () => {
  it('sends the preview’s confirmation token with the previewed operation', async () => {
    const fake = fakeFeature({ confirmation: confirmation(false) });
    const apply = createStructureApply(fake.feature, { connectionId: 'c1', database: 'shop' });
    await apply.preview(OP);
    expect(await apply.apply(OP)).toEqual({ status: 'applied', executed: 5 });
    expect(fake.confirm).not.toHaveBeenCalled();
    expect(fake.apply).toHaveBeenCalledWith({
      connectionId: 'c1',
      database: 'shop',
      op: OP,
      confirmationToken: 'token-1',
    });
  });

  it('runs executionConfirm with the confirmation first when the typed name is required', async () => {
    const fake = fakeFeature({ confirmation: confirmation(true), confirmed: false });
    const apply = createStructureApply(fake.feature, { connectionId: 'c1', database: 'shop' });
    await apply.preview(OP);
    expect(await apply.apply(OP)).toEqual({ status: 'cancelled' });
    expect(fake.confirm).toHaveBeenCalledWith({ ...confirmation(true), origin: 'structure' });
    expect(fake.apply).not.toHaveBeenCalled();

    const accepted = fakeFeature({ confirmation: confirmation(true), confirmed: true });
    const again = createStructureApply(accepted.feature, { connectionId: 'c1', database: 'shop' });
    await again.preview(OP);
    expect((await again.apply(OP)).status).toBe('applied');
    expect(accepted.confirm).toHaveBeenCalledBefore(accepted.apply);
  });

  it('refuses an operation that changed after the preview, and before any preview', async () => {
    const fake = fakeFeature({});
    const apply = createStructureApply(fake.feature, { connectionId: 'c1', database: 'shop' });
    expect(await apply.apply(OP)).toEqual({ status: 'stale' });
    await apply.preview(OP);
    const edited: StructureOperation = { ...OP, changes: [{ kind: 'setComment', comment: 'y' }] };
    expect(apply.isCurrent(edited)).toBe(false);
    expect(await apply.apply(edited)).toEqual({ status: 'stale' });
    expect(fake.apply).not.toHaveBeenCalled();
  });

  it('reports how many statements a failed apply left applied', async () => {
    const fake = fakeFeature({
      apply: () =>
        Promise.reject(suiteError('QUERY_ERROR', 'duplicate column', { data: { executedStatements: 2 } })),
    });
    const apply = createStructureApply(fake.feature, { connectionId: 'c1', database: 'shop' });
    await apply.preview(OP);
    expect(await apply.apply(OP)).toMatchObject({
      status: 'failed',
      executed: 2,
      total: 5,
      error: { code: 'QUERY_ERROR', message: 'duplicate column' },
    });
  });

  it('asks for a new review when the core wants a confirmation again (an expired token)', async () => {
    const fake = fakeFeature({ apply: () => Promise.resolve(confirmation(false)) });
    const apply = createStructureApply(fake.feature, { connectionId: 'c1', database: 'shop' });
    await apply.preview(OP);
    expect(await apply.apply(OP)).toEqual({ status: 'stale' });
    expect(apply.state.value).toBeNull();
  });
});

describe('review dialog on the mock core (acceptance criterion 2)', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  async function stageOn(connectionId: string, table: string): Promise<TestApp> {
    app = await mountStructure(connectionId);
    await openStructure(app, await findRef(app, connectionId, table));
    await showSection('columns');
    return app;
  }

  it('previews statements, warnings and transactionality, applies, reloads and clears the staged changes', async () => {
    const opened = await stageOn(CONNECTION_IDS.localSqlite, 'customers');
    await click('structure.column.phone.drop');
    await click('structure.columns.add');
    await type('structure.column.new1.name', 'nickname');
    await select('structure.column.new1.type.base', 'TEXT');
    await click('structure.toolbar.review');

    await waitFor('structure.review');
    const sql = await waitForEditorText('structure.review.statements');
    expect(sql).toContain('DROP COLUMN');
    expect(sql).toContain('nickname');
    expect(byTestId('structure.review.warnings')?.textContent).toContain('phone');
    expect(byTestId('structure.review.warnings')?.classList.contains('text-warning')).toBe(true);
    expect(byTestId('structure.review.transactional')?.textContent).toContain('one transaction');
    expect(byTestId('structure.review.apply')?.textContent).toContain('Apply 2 statements');

    await click('structure.review.apply');
    await eventually(() => expect(byTestId('structure.review')).toBeNull());
    await eventually(() => expect(byTestId('structure.column.nickname')).not.toBeNull());
    expect(byTestId('structure.column.phone')).toBeNull();
    expect(byTestId('structure.pending')).toBeNull();
    const ref = await findRef(opened, CONNECTION_IDS.localSqlite, 'customers');
    const table = await opened.shell.featureContext.core.schema.table({ ref });
    expect(table.columns.map((c) => c.name)).toContain('nickname');
  });

  it('cancelling the review applies nothing and keeps the staged changes', async () => {
    await stageOn(CONNECTION_IDS.localSqlite, 'customers');
    await type('structure.column.phone.comment', 'Mobile');
    await click('structure.toolbar.review');
    await waitFor('structure.review');
    await click('structure.review.cancel');
    expect(byTestId('structure.review')).toBeNull();
    expect(byTestId('structure.pending')).not.toBeNull();
  });

  it('explains a partial failure ("applied 1 of 2 statements") and reloads the structure', async () => {
    // MySQL runs DDL statement by statement: the comment change lands, then adding a duplicate column fails.
    await stageOn(CONNECTION_IDS.stagingShop, 'customers');
    await type('structure.column.phone.comment', 'Mobile');
    await click('structure.columns.add');
    await type('structure.column.new1.name', 'email');
    await select('structure.column.new1.type.base', 'text');
    await click('structure.toolbar.review');
    await waitFor('structure.review');
    expect(byTestId('structure.review.transactional')?.textContent).toContain('one statement at a time');
    await click('structure.review.apply');
    const failure = await waitFor('structure.review.failure', 20_000);
    expect(failure.textContent).toContain('Applied 1 of 2 statements');
    expect(failure.textContent).toContain('already exists');
    // The structure reloads with the part that ran; the staged changes are gone with it.
    await click('structure.review.cancel');
    await settle();
    expect(byTestId('structure.pending')).toBeNull();
    await showSection('columns');
    await eventually(() =>
      expect((byTestId('structure.column.phone.comment') as HTMLInputElement | null)?.value).toBe('Mobile'),
    );
  });

  it('requires the typed connection name to apply a destructive change on production', async () => {
    const opened = await stageOn(CONNECTION_IDS.prodEu, 'customers');
    await click('structure.column.phone.drop');
    await click('structure.toolbar.review');
    await waitFor('structure.review');
    await click('structure.review.apply');
    const typed = (await waitFor('shell.dialog.typedName')) as HTMLInputElement;
    expect(byTestId('shell.dialog.confirm')?.hasAttribute('disabled')).toBe(true);
    typed.value = 'prod-eu';
    typed.dispatchEvent(new Event('input'));
    await settle();
    await click('shell.dialog.confirm');
    await eventually(() => expect(byTestId('structure.review')).toBeNull());
    const ref = await findRef(opened, CONNECTION_IDS.prodEu, 'customers');
    const table = await opened.shell.featureContext.core.schema.table({ ref });
    expect(table.columns.map((c) => c.name)).not.toContain('phone');
  });
});
