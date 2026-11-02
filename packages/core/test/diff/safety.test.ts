import type { ConfirmationRequired, DiffOptions } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { applySchemaDiff } from '#core/diff';
import { gatedSummaries } from '#core/diff/apply';
import { compareModels } from '#core/diff/compare';
import type { ScopeModel } from '#core/diff/model';
import { scriptSelection } from '#core/diff/script';
import { requiresTypedName } from '#core/runtime/safety/rules';
import { column, ddl, tableDef } from '../schema/setup';
import { setupScopes } from './fake-scopes';
import { col, OPTIONS, readableDialect, scope, table, tableRef } from './models';

// The dataLoss reason (WP 5.12 §2.5, K3, Task 5.2): the classifier can't see that a narrowed column or a dropped enum
// value loses data, so statements from destructive items carry `dataLoss` and count as destructive. On production
// the gate then asks for the typed name, as for a drop.

const dialect = readableDialect();
const id = col('id', 'integer', { nullable: false });

/** Whether production would ask for the typed connection name before the whole script. */
async function typedName(
  source: ScopeModel,
  target: ScopeModel,
  options: Partial<DiffOptions> = {},
): Promise<boolean> {
  const comparison = await compareModels(source, target, { ...OPTIONS, ...options }, dialect);
  const script = await scriptSelection(
    { planned: comparison.planned, target },
    comparison.items.map((i) => i.id),
    dialect,
    true,
  );
  return requiresTypedName('production', gatedSummaries(script, dialect.sqlToolsDialect), true);
}

const notes = (...columns: ReturnType<typeof col>[]) =>
  scope('public', { tables: [table('notes', [id, ...columns], { primaryKey: ['id'] })] });

describe('dataLoss', () => {
  it('makes production ask for the typed name before a dropped column', async () => {
    expect(await typedName(notes(), notes(col('body', 'text')))).toBe(true);
  });

  it('makes production ask for the typed name before varchar(255) becomes varchar(10)', async () => {
    expect(
      await typedName(
        notes(col('body', 'character varying(10)')),
        notes(col('body', 'character varying(255)')),
      ),
    ).toBe(true);
  });

  it('makes production ask for the typed name before an enum loses a value', async () => {
    const type = (values: string[]) => ({ ref: tableRef('mood', 'public', 'type'), values, ddl: '' });
    expect(
      await typedName(
        scope('public', { enums: [type(['ok'])] }),
        scope('public', { enums: [type(['ok', 'bad'])] }),
      ),
    ).toBe(true);
  });

  it('asks nothing more for an added nullable column', async () => {
    expect(await typedName(notes(col('body', 'text')), notes())).toBe(false);
  });

  it('marks exactly the statements of destructive items', async () => {
    const comparison = await compareModels(
      notes(col('added', 'text')),
      notes(col('dropped', 'text')),
      OPTIONS,
      dialect,
    );
    const script = await scriptSelection(
      { planned: comparison.planned, target: notes(col('dropped', 'text')) },
      comparison.items.map((i) => i.id),
      dialect,
      true,
    );
    expect(
      gatedSummaries(script, 'postgres').map((s) => s.classification.reasons.includes('dataLoss')),
    ).toEqual([false, true]);
  });
});

describe('diff.apply through the gate', () => {
  /** `notes.body` is varchar(255) in public and varchar(10) in staging: applying narrows it. */
  async function narrowing(config: { environment?: 'production'; safeMode: 'confirmDestructive' }) {
    const setup = await setupScopes({ config });
    await setup.behindTheBack(
      ...ddl({
        kind: 'createTable',
        table: tableDef('notes', [column('id', 'integer'), column('body', 'varchar(255)')]),
      }),
      ...ddl({
        kind: 'createTable',
        table: tableDef('notes', [column('id', 'integer'), column('body', 'varchar(10)')], {
          schema: 'staging',
        }),
      }),
    );
    const diff = await setup.compare();
    const body = diff.items.filter((i) => i.name === 'body').map((i) => i.id);
    expect(diff.items.find((i) => i.name === 'body')?.destructive).toBe(true);
    return { setup, diff, body };
  }

  it('asks production for the typed name before a narrowing change', async () => {
    const { setup, diff, body } = await narrowing({
      environment: 'production',
      safeMode: 'confirmDestructive',
    });
    const asked = (await applySchemaDiff(setup.services, {
      diffId: diff.diffId,
      selection: body,
    })) as ConfirmationRequired;
    expect(asked).toMatchObject({ status: 'needsConfirmation', requireTypedName: true });
    expect(asked.statements.every((s) => s.classification.reasons.includes('dataLoss'))).toBe(true);
  });

  it('asks confirmDestructive to confirm a narrowing change, and runs it with the token once', async () => {
    const { setup, diff, body } = await narrowing({ safeMode: 'confirmDestructive' });
    const asked = (await applySchemaDiff(setup.services, {
      diffId: diff.diffId,
      selection: body,
    })) as ConfirmationRequired;
    expect(asked).toMatchObject({ status: 'needsConfirmation', requireTypedName: false });
    await expect(
      applySchemaDiff(setup.services, {
        diffId: diff.diffId,
        selection: body,
        confirmationToken: asked.token,
      }),
    ).resolves.toMatchObject({ status: 'done' });
  });

  it('runs a change that loses nothing without asking at confirmDestructive', async () => {
    const setup = await setupScopes({ config: { safeMode: 'confirmDestructive' } });
    const diff = await setup.compare();
    const audit = diff.items.filter((i) => i.name === 'audit').map((i) => i.id);
    await expect(applySchemaDiff(setup.services, { diffId: diff.diffId, selection: audit })).resolves.toEqual(
      {
        status: 'done',
        executed: 1,
      },
    );
  });

  it('refuses at readOnly', async () => {
    const setup = await setupScopes();
    const diff = await setup.compare();
    const config = setup.store.connections.get('conn-1');
    if (!config) throw new Error('no connection');
    setup.store.connections.save({ ...config, safeMode: 'readOnly' });
    await expect(
      applySchemaDiff(setup.services, { diffId: diff.diffId, selection: diff.items.map((i) => i.id) }),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });
});
