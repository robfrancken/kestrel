import { DIFF_HELD_MAX, DIFF_OBJECT_KINDS, type DiffOptions } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';
import type { TargetName } from './_harness/targets';
import { openFixture, openSqlite, setSafeMode, withItems } from './_harness/live';
import type { CoreClient } from '@suite/rpc';

// diff.* (WP 4.1, frozen for WP 5.12). The core compares, scripts (WP 5.12 PR 3) and applies (PR 5) on two SQLite files
// here; the cases on the mock's Postgres and MySQL fixtures stay mock-only (the core target has only SQLite: the
// integration tests cover those engines). The mock's diff is the same for any two schemas and applies nothing, so the
// shared cases check what both answer alike.

const OPTIONS: DiffOptions = {
  ignoreWhitespace: true,
  ignoreColumnOrder: true,
  ignoreComments: false,
  ignoreOwner: true,
  ignoreGrants: true,
  ignoreTablespace: true,
  kinds: [...DIFF_OBJECT_KINDS],
  renames: [],
};

/**
 * Two SQLite scopes: `source` holds `contract_items`, `target` doesn't (on the mock, both are its one fixture SQLite
 * connection, whose diff is fixed).
 */
async function sqliteScopes(core: CoreClient, target: TargetName, holds: 'source' | 'target' = 'source') {
  const withTable = (await withItems(core, target, 0)).connectionId;
  const empty = await openSqlite(core, target);
  const scope = (connectionId: string) => ({ connectionId, database: null, schema: null });
  return holds === 'source'
    ? { source: scope(withTable), target: scope(empty) }
    : { source: scope(empty), target: scope(withTable) };
}

/** A second table on a connection, so a diff has two destructive items to confirm apart. */
async function addExtra(core: CoreClient, connectionId: string): Promise<void> {
  const column = (name: string, dataType: string) => ({
    name,
    dataType,
    nullable: true,
    default: { kind: 'none' as const },
    autoIncrement: false,
    comment: null,
    collation: null,
  });
  const applied = await core.structure.apply({
    connectionId,
    database: null,
    op: {
      kind: 'createTable',
      table: {
        database: null,
        schema: null,
        name: 'contract_extra',
        columns: [column('id', 'INTEGER'), column('note', 'TEXT')],
        primaryKey: ['id'],
        indexes: [],
        foreignKeys: [],
        checks: [],
        uniques: [],
        comment: null,
        options: {},
      },
    },
  });
  if (applied.status !== 'applied') throw new Error('Creating contract_extra asked for a confirmation');
}

/** Two SQLite scopes whose target holds two tables the source lacks, at confirmDestructive. */
async function twoDrops(core: CoreClient, target: TargetName) {
  const scopes = await sqliteScopes(core, target, 'target');
  await addExtra(core, scopes.target.connectionId);
  await setSafeMode(core, scopes.target.connectionId, 'confirmDestructive');
  return scopes;
}

contract('diff', ({ test }) => {
  test('applies a selection, and a second compare finds nothing left', async ({ core, target }) => {
    const scopes = await sqliteScopes(core, target);
    // The mock's fixed diff drops things: no confirmation at off.
    await setSafeMode(core, scopes.target.connectionId, 'off');
    const diff = await core.diff.compare({ ...scopes, options: OPTIONS });
    const selection = diff.items.map((item) => item.id);
    const scripted = await core.diff.script({ diffId: diff.diffId, selection });
    await expect(core.diff.apply({ diffId: diff.diffId, selection })).resolves.toEqual({
      status: 'done',
      executed: scripted.statements.length,
    });
    // The mock applies nothing; the core changed the target.
    if (target === 'core')
      expect((await core.diff.compare({ ...scopes, options: OPTIONS })).items).toEqual([]);
  });

  test('confirmDestructive asks once, and the token confirms only what it was given for', async ({
    core,
    target,
  }) => {
    const scopes = await twoDrops(core, target);
    const diff = await core.diff.compare({ ...scopes, options: OPTIONS });
    const [first, second] = diff.items.filter((item) => item.destructive).map((item) => item.id);
    if (first === undefined || second === undefined) throw new Error('The diff drops two things');
    const asked = await core.diff.apply({ diffId: diff.diffId, selection: [first] });
    if (asked.status !== 'needsConfirmation') throw new Error('A drop asks at confirmDestructive');
    const token = asked.token;
    await expect(
      core.diff.apply({ diffId: diff.diffId, selection: [first], confirmationToken: token }),
    ).resolves.toMatchObject({
      status: 'done',
    });
    await expect(
      core.diff.apply({ diffId: diff.diffId, selection: [second], confirmationToken: token }),
    ).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  test('refuses a token from another diff', async ({ core, target }) => {
    const scopes = await twoDrops(core, target);
    const one = await core.diff.compare({ ...scopes, options: OPTIONS });
    const other = await core.diff.compare({ ...scopes, options: OPTIONS });
    const destructive = (diff: typeof one) =>
      diff.items.filter((item) => item.destructive).map((item) => item.id);
    const asked = await core.diff.apply({ diffId: one.diffId, selection: destructive(one) });
    if (asked.status !== 'needsConfirmation') throw new Error('A drop asks at confirmDestructive');
    await expect(
      core.diff.apply({
        diffId: other.diffId,
        selection: destructive(other),
        confirmationToken: asked.token,
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  test('readOnly refuses apply', async ({ core, target }) => {
    const scopes = await sqliteScopes(core, target);
    const diff = await core.diff.compare({ ...scopes, options: OPTIONS });
    await setSafeMode(core, scopes.target.connectionId, 'readOnly');
    await expect(
      core.diff.apply({ diffId: diff.diffId, selection: diff.items.map((item) => item.id) }),
    ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });

  test('compares two SQLite files and scripts the difference', async ({ core, target }) => {
    const scopes = await sqliteScopes(core, target);
    const diff = await core.diff.compare({ ...scopes, options: OPTIONS });
    expect(diff.engine).toBe('sqlite');
    expect(diff.items.some((item) => item.kind === 'table' && item.change === 'added')).toBe(true);
    const scripted = await core.diff.script({
      diffId: diff.diffId,
      selection: diff.items.map((item) => item.id),
    });
    expect(scripted.statements.some((sql) => /^CREATE TABLE/i.test(sql))).toBe(true);
    for (const sql of scripted.statements) expect(scripted.text).toContain(sql);
    expect(scripted.transactional).toBe(true);
  });

  test('flags a removed table as destructive, in the diff and in the script', async ({ core, target }) => {
    const scopes = await sqliteScopes(core, target, 'target');
    const diff = await core.diff.compare({ ...scopes, options: OPTIONS });
    const destructive = diff.items.filter((item) => item.destructive);
    expect(destructive.some((item) => item.kind === 'table' && item.change === 'removed')).toBe(true);
    const scripted = await core.diff.script({
      diffId: diff.diffId,
      selection: diff.items.map((item) => item.id),
    });
    expect([...scripted.destructiveItemIds].sort()).toEqual(destructive.map((item) => item.id).sort());
    expect(scripted.statements.some((sql) => /^DROP TABLE/i.test(sql))).toBe(true);
  });

  test('names an unknown item, and answers diffExpired once a diff is dropped', async ({ core, target }) => {
    const scopes = await sqliteScopes(core, target);
    const compare = () => core.diff.compare({ ...scopes, options: OPTIONS });
    const first = await compare();
    await expect(core.diff.script({ diffId: first.diffId, selection: ['nope'] })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unknownDiffItem' },
    });
    for (let i = 0; i < DIFF_HELD_MAX; i++) await compare();
    await expect(core.diff.script({ diffId: first.diffId, selection: ['i1'] })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'diffExpired' },
    });
  });

  test(
    'script drops foreign keys before tables',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const scope = { connectionId, database: 'shop', schema: 'public' };
      const diff = await core.diff.compare({ source: scope, target: scope, options: OPTIONS });
      const selection = diff.items.map((item) => item.id);
      const { statements, text } = await core.diff.script({ diffId: diff.diffId, selection });
      const firstDropTable = statements.findIndex((sql) => sql.startsWith('DROP TABLE'));
      const lastDropKey = statements.findLastIndex((sql) => / DROP CONSTRAINT /.test(sql));
      expect(firstDropTable).toBeGreaterThan(-1);
      expect(lastDropKey).toBeGreaterThan(-1);
      expect(lastDropKey).toBeLessThan(firstDropTable);
      expect(text).toContain(statements[0]);
      const laravel = await core.diff.script({ diffId: diff.diffId, selection, format: 'laravel' });
      expect(laravel.text).toContain('extends Migration');
    },
    { mockOnly: '5.12' },
  );

  test(
    'refuses different engines',
    async ({ core }) => {
      const postgres = await openFixture(core, 'prod-eu');
      const mysql = await openFixture(core, 'staging-shop');
      await expect(
        core.diff.compare({
          source: { connectionId: postgres, database: 'shop', schema: 'public' },
          target: { connectionId: mysql, database: 'shop', schema: null },
          options: OPTIONS,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'engineMismatch' } });
    },
    { mockOnly: '5.12' },
  );

  test(
    'flags destructive items',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const scope = { connectionId, database: 'shop', schema: 'public' };
      const diff = await core.diff.compare({ source: scope, target: scope, options: OPTIONS });
      const destructive = diff.items.filter((item) => item.destructive).map((item) => item.name);
      expect(destructive).toContain('legacy_orders');
      const selection = diff.items.map((item) => item.id);
      const scripted = await core.diff.script({ diffId: diff.diffId, selection });
      expect(scripted.destructiveItemIds.sort()).toEqual(
        diff.items
          .filter((item) => item.destructive)
          .map((item) => item.id)
          .sort(),
      );
      const asked = await core.diff.apply({ diffId: diff.diffId, selection });
      expect(asked).toMatchObject({ status: 'needsConfirmation', requireTypedName: true });
    },
    { mockOnly: '5.12' },
  );
  test(
    'apply on readOnly is rejected',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      await setSafeMode(core, connectionId, 'readOnly');
      const scope = { connectionId, database: 'shop', schema: 'public' };
      const diff = await core.diff.compare({ source: scope, target: scope, options: OPTIONS });
      await expect(core.diff.apply({ diffId: diff.diffId, selection: ['i1'] })).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
    },
    { mockOnly: '5.12' },
  );

  test(
    'holds a few diffs per connection under random ids, and names what it refuses',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const scope = { connectionId, database: 'shop', schema: 'public' };
      const compare = () => core.diff.compare({ source: scope, target: scope, options: OPTIONS });
      const first = await compare();
      expect(first.diffId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      await expect(core.diff.script({ diffId: first.diffId, selection: ['nope'] })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'unknownDiffItem' },
      });
      for (let i = 0; i < DIFF_HELD_MAX; i++) await compare();
      await expect(core.diff.script({ diffId: first.diffId, selection: ['i1'] })).rejects.toMatchObject({
        code: 'NOT_FOUND',
        data: { reason: 'diffExpired' },
      });
    },
    { mockOnly: '5.12' },
  );
  test(
    'asks for the typed name before a change that loses data',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const scope = { connectionId, database: 'shop', schema: 'public' };
      const diff = await core.diff.compare({ source: scope, target: scope, options: OPTIONS });
      expect(diff.warnings).toContain('Domains and composite types are not compared.');
      const enumChange = diff.items.find((item) => item.kind === 'enum');
      if (!enumChange) throw new Error('The fixture diff changes an enum');
      const asked = await core.diff.apply({ diffId: diff.diffId, selection: [enumChange.id] });
      if (asked.status !== 'needsConfirmation') throw new Error('production asks before a lossy change');
      expect(asked.requireTypedName).toBe(true);
      expect(asked.statements.some((s) => s.classification.reasons.includes('dataLoss'))).toBe(true);
    },
    { mockOnly: '5.12' },
  );

  test(
    'compares MySQL with MariaDB, as one family, and writes a forward-only Laravel migration',
    async ({ core }) => {
      const mysql = await openFixture(core, 'staging-shop');
      const mariadb = await openFixture(core, 'dev-maria');
      const diff = await core.diff.compare({
        source: { connectionId: mysql, database: 'shop', schema: null },
        target: { connectionId: mariadb, database: 'shop', schema: null },
        options: OPTIONS,
      });
      expect(diff.engine).toBe('mariadb');
      const { text } = await core.diff.script({
        diffId: diff.diffId,
        selection: diff.items.map((item) => item.id),
        format: 'laravel',
      });
      expect(text).toContain('DB::unprepared(');
      expect(text).toMatch(/public function down\(\): void\s*\{\s*\/\/[^\n]*\n\s*\}/);
    },
    { mockOnly: '5.12' },
  );
});
