import { DIFF_HELD_MAX, DIFF_OBJECT_KINDS, type DiffOptions } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';
import { openFixture, setSafeMode } from './_harness/live';

// diff.* (WP 4.1, frozen for WP 5.12). The core answers UNSUPPORTED until 5.12, so every case is mock-only.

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

contract('diff', ({ test }) => {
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
