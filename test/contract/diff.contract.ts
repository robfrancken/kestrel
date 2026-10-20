import { DIFF_OBJECT_KINDS, type DiffOptions } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';
import { openFixture } from './_harness/live';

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
});
