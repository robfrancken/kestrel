import { describe, expect, it } from 'vitest';

import {
  DatabaseProjectSectionSchema,
  MASKING_FUNCTIONS,
  NAMESPACE_OWNERS,
  ProjectFileSchema,
  RowsDiffSchema,
  SNAPSHOT_INPUT_REASONS,
  SNAPSHOTS_EVENTS,
  SNAPSHOTS_METHODS,
  SnapshotPlanSchema,
  SnapshotSchema,
  defaultSettings,
  isLocalSnapshotTarget,
  type RowsDiff,
  type Snapshot,
  type SnapshotPlan,
} from '../index';

// Capture and snapshot design §9–§14 and §16.2 (2.34.0): the snapshots.* namespace, masking and the step diff.

const ID = '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f';
const action = SNAPSHOTS_METHODS['snapshots.plan'].params;

const snapshot: Snapshot = {
  id: ID,
  kind: 'restorable',
  engine: 'postgres',
  connectionId: 'c1',
  database: 'shop',
  method: 'template',
  label: 'Before refunds',
  origin: 'user',
  siteId: null,
  bytes: 8_192_000,
  createdAt: '2026-10-27T09:15:31.000Z',
};

const plan: SnapshotPlan = {
  planId: 'plan-1',
  action: 'clone',
  target: { connectionName: 'local.sqlite', database: 'shop', environment: 'local', replaced: false },
  steps: [
    { title: 'Create the staging database', sql: 'CREATE DATABASE "shop__masking_1"', argv: null },
    { title: 'Stream the tables', sql: null, argv: ['pg_dump', '--data-only', '--table', 'users', 'shop'] },
  ],
  masking: [{ table: 'users', column: 'email', fn: 'email', reason: 'name' }],
  checkByHand: [{ table: 'users', column: 'notes' }],
  estimateBytes: null,
  confirmation: null,
  warnings: ['largeDatabase'],
};

const diff: RowsDiff = {
  id: ID,
  tables: [
    {
      name: 'refunds',
      inserted: [{ id: 7, amount: 10 }],
      updated: [{ key: { id: 3 }, changes: { status: { from: 'open', to: 'refunded' } } }],
      deleted: [],
      omitted: 0,
      keyless: false,
    },
  ],
  omittedTables: 0,
};

describe('snapshots (capture and snapshot design §16.2)', () => {
  it('is a shared namespace, implemented in WP 13.19 (the engine in 13.19a, the diff in 13.19b)', () => {
    expect(NAMESPACE_OWNERS.snapshots).toBe('shared');
    for (const spec of Object.values(SNAPSHOTS_METHODS)) expect(spec.impl).toBe('13.19');
    expect(SNAPSHOTS_EVENTS['snapshots.changed'].routing).toBe('broadcast');
  });

  it('plans each action, strictly', () => {
    for (const ok of [
      { action: 'create', connectionId: 'c1', database: 'shop' },
      { action: 'create', connectionId: 'c1', database: 'shop', label: 'Before refunds' },
      { action: 'restore', snapshotId: ID, into: { connectionId: 'c1', database: 'shop_copy' } },
      {
        action: 'clone',
        from: { connectionId: 'c2', database: 'shop', tables: ['users', 'orders'] },
        into: { connectionId: 'c1', database: 'shop' },
        masking: 'project',
      },
      { action: 'remove', snapshotId: ID },
    ])
      expect(action.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    for (const bad of [
      { action: 'drop', connectionId: 'c1', database: 'shop' },
      { action: 'create', connectionId: 'c1', database: 'shop', extra: true },
      { action: 'create', connectionId: '', database: 'shop' },
      { action: 'create', connectionId: 'c1', database: 'd'.repeat(257) },
      { action: 'create', connectionId: 'c1', database: 'shop\u0000' },
      { action: 'create', connectionId: 'c1', database: 'shop', label: 'l'.repeat(129) },
      { action: 'restore', snapshotId: '../etc', into: { connectionId: 'c1', database: 'shop' } },
      { action: 'remove', snapshotId: ID.toUpperCase() },
      {
        action: 'clone',
        from: { connectionId: 'c2', database: 'shop', tables: [] },
        into: { connectionId: 'c1', database: 'shop' },
        masking: 'project',
      },
      {
        action: 'clone',
        from: {
          connectionId: 'c2',
          database: 'shop',
          tables: Array.from({ length: 1001 }, (_, n) => `t${n}`),
        },
        into: { connectionId: 'c1', database: 'shop' },
        masking: 'project',
      },
      {
        action: 'clone',
        from: { connectionId: 'c2', database: 'shop' },
        into: { connectionId: 'c1', database: 'shop' },
        masking: 'rules',
      },
    ])
      expect(action.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('applies a plan by id, with the gate’s token when it asked for one', () => {
    const apply = SNAPSHOTS_METHODS['snapshots.apply'].params;
    expect(apply.safeParse({ planId: 'plan-1' }).success).toBe(true);
    expect(apply.safeParse({ planId: 'plan-1', confirmationToken: 'tok' }).success).toBe(true);
    expect(apply.safeParse({ planId: '' }).success).toBe(false);
    expect(apply.safeParse({ planId: 'p'.repeat(65) }).success).toBe(false);
    for (const planId of ['../plan', 'plan 1', 'plan\n1', 'plän'])
      expect(apply.safeParse({ planId }).success, planId).toBe(false);
    expect(SnapshotPlanSchema.safeParse({ ...plan, planId: '../plan' }).success).toBe(false);
    expect(apply.safeParse({ planId: 'plan-1', confirmationToken: 't'.repeat(257) }).success).toBe(false);
  });

  it('lists at most 500 snapshots, by connection or site', () => {
    const list = SNAPSHOTS_METHODS['snapshots.list'];
    expect(list.params.safeParse({}).success).toBe(true);
    expect(list.params.safeParse({ connectionId: 'c1', siteId: 'site-1' }).success).toBe(true);
    expect(list.params.safeParse({ siteId: 'x'.repeat(65) }).success).toBe(false);
    expect(list.result.safeParse(Array.from({ length: 500 }, () => snapshot)).success).toBe(true);
    expect(list.result.safeParse(Array.from({ length: 501 }, () => snapshot)).success).toBe(false);
    expect(SnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });

  it('describes a plan: steps as text or argv, the masking table and what to check by hand', () => {
    expect(SnapshotPlanSchema.parse(plan)).toEqual(plan);
    expect(SnapshotPlanSchema.safeParse({ ...plan, warnings: ['dropsTables'] }).success).toBe(false);
    expect(
      SnapshotPlanSchema.safeParse({ ...plan, masking: [{ ...plan.masking[0]!, fn: 'shuffle' }] }).success,
    ).toBe(false);
  });

  it('caps a diff at 50 tables and 100 rows a table (§14)', () => {
    expect(RowsDiffSchema.parse(diff)).toEqual(diff);
    const table = diff.tables[0]!;
    expect(
      RowsDiffSchema.safeParse({ ...diff, tables: Array.from({ length: 51 }, () => table) }).success,
    ).toBe(false);
    const rows = Array.from({ length: 51 }, (_, id) => ({ id }));
    expect(
      RowsDiffSchema.safeParse({ ...diff, tables: [{ ...table, inserted: rows, deleted: rows }] }).success,
    ).toBe(false);
    expect(
      RowsDiffSchema.safeParse({
        ...diff,
        tables: [{ ...table, inserted: rows.slice(0, 50), updated: [], deleted: rows.slice(0, 50) }],
      }).success,
    ).toBe(true);
    expect(SNAPSHOTS_METHODS['snapshots.diff.get'].params.safeParse({ diffId: 'x' }).success).toBe(false);
  });

  it('refuses with §16.2’s five INVALID_INPUT reasons, and an unmasked clone from elsewhere', () => {
    expect([...SNAPSHOT_INPUT_REASONS]).toEqual([
      'targetNotLocal',
      'productionSource',
      'storageFull',
      'otherSessions',
      'maskingIncomplete',
      'maskingRequired',
    ]);
  });

  it('writes only to local targets (§12)', () => {
    // A linked connection: every environment it is linked to must be local, and its own tag can't say otherwise.
    expect(isLocalSnapshotTarget({ tag: 'local', linkedTags: ['local'] })).toBe(true);
    expect(isLocalSnapshotTarget({ tag: 'development', linkedTags: ['local', 'local'] })).toBe(true);
    expect(isLocalSnapshotTarget({ tag: 'production', linkedTags: ['local'] })).toBe(false);
    expect(isLocalSnapshotTarget({ tag: 'local', linkedTags: ['local', 'staging'] })).toBe(false);
    expect(isLocalSnapshotTarget({ tag: 'local', linkedTags: ['development'] })).toBe(false);
    // An unlinked connection: its own tag, local or development.
    expect(isLocalSnapshotTarget({ tag: 'local', linkedTags: [] })).toBe(true);
    expect(isLocalSnapshotTarget({ tag: 'development', linkedTags: [] })).toBe(true);
    for (const tag of ['testing', 'staging', 'production'] as const)
      expect(isLocalSnapshotTarget({ tag, linkedTags: [] }), tag).toBe(false);
  });

  it('defaults its settings as §11 says', () => {
    const settings = defaultSettings();
    expect(settings['snapshots.maxGiB']).toBe(10);
    expect(settings['snapshots.autoKeep']).toBe(3);
  });
});

describe('masking rules in the project file’s database section (§13)', () => {
  const masking = {
    tables: { users: { email: 'email', name: 'name', notes: 'null' } },
    columns: { phone: 'phone', vat_number: 'hash' },
    keep: ['users.locale'],
  };

  it('offers the nine functions', () => {
    expect([...MASKING_FUNCTIONS]).toEqual([
      'email',
      'name',
      'phone',
      'text',
      'hash',
      'date',
      'ip',
      'null',
      'keep',
    ]);
  });

  it('parses §13.1’s example, and keeps keys it doesn’t know', () => {
    expect(DatabaseProjectSectionSchema.parse({ masking })).toEqual({ masking });
    expect(DatabaseProjectSectionSchema.parse({ other: 1 })).toEqual({ other: 1 });
  });

  it('refuses a function it doesn’t know, a malformed keep and an unknown masking key', () => {
    const parse = (value: unknown) => DatabaseProjectSectionSchema.safeParse({ masking: value }).success;
    expect(parse({ columns: { phone: 'scramble' } })).toBe(false);
    expect(parse({ tables: { users: { email: 'SELECT 1' } } })).toBe(false);
    expect(parse({ keep: ['locale'] })).toBe(false);
    expect(parse({ keep: ['a.b.c'] })).toBe(false);
    expect(parse({ rules: {} })).toBe(false);
    expect(parse({ columns: { ['c'.repeat(129)]: 'text' } })).toBe(false);
    // A `__proto__` key is dropped, never set as a prototype.
    const parsed = DatabaseProjectSectionSchema.parse(
      JSON.parse('{"masking":{"columns":{"__proto__":"text"}}}'),
    );
    expect(Object.getPrototypeOf(parsed.masking?.columns)).toBe(Object.prototype);
    expect(parsed.masking?.columns).toEqual({});
    expect(parse({ keep: Array.from({ length: 1001 }, (_, n) => `t.c${n}`) })).toBe(false);
  });

  it('names any table or column, `user` and `username` included: their values are only function names', () => {
    const section = {
      masking: {
        tables: { user: { username: 'name', password: 'text' } },
        columns: { username: 'name', token: 'text' },
        keep: ['user.locale'],
      },
    };
    expect(DatabaseProjectSectionSchema.safeParse(section).success).toBe(true);
    expect(ProjectFileSchema.safeParse({ version: 1, environments: [], database: section }).success).toBe(
      true,
    );
  });

  it('refuses the project file’s forbidden keys anywhere else, as the whole file does', () => {
    const file = (database: unknown) =>
      ProjectFileSchema.safeParse({ version: 1, environments: [], database });
    for (const section of [
      { token: 'x' },
      { masking: { columns: { phone: 'phone' } }, user: 'ana' },
      // Only a rule's own key is a table or column name: anything nested under one is checked again.
      { masking: { tables: { user: { email: { password: 'x' } } } } },
      { masking: { columns: { phone: { secret: 'x' } } } },
    ]) {
      expect(DatabaseProjectSectionSchema.safeParse(section).success, JSON.stringify(section)).toBe(false);
      expect(file(section).success, JSON.stringify(section)).toBe(false);
    }
    // Another applet's section never gets the exemption.
    expect(
      ProjectFileSchema.safeParse({
        version: 1,
        environments: [],
        code: { masking: { columns: { user: 'x' } } },
      }).success,
    ).toBe(false);
  });
});
