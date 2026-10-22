import { PASSWORD_MASK, type ConsoleEntry } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';
import { openFixture, openSqlite, setSafeMode } from './_harness/live';

// users.* (WP 4.1, WP 5.11). The core target has only SQLite, which has no users or roles: both targets answer
// UNSUPPORTED there. The cases on the mock's Postgres and MySQL fixtures stay mock-only; the core's integration tests
// cover those servers (as activity.contract.ts does). Apply runs under the `admin` safety origin; a password never
// appears in a preview, a result, an error, the console log or history. WP 5.11 PR 1 (K2): the list marks the connection's own account and says what limits it, and each previewed
// statement names its operation; display text masks a password as PASSWORD_MASK, which isn't SQL.

const PASSWORD = 'Tr0ub4dor&3-horse';
const create = (name: string) => [
  {
    kind: 'createPrincipal' as const,
    principal: { name, kind: 'role' as const, canLogin: true, attributes: {}, password: PASSWORD },
  },
  { kind: 'setPassword' as const, name, password: PASSWORD },
];

contract('users', ({ test }) => {
  test(
    'preview masks a password',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const entries: ConsoleEntry[] = [];
      core.on('console.entry', (entry) => entries.push(entry));
      const operations = create('suite_contract_masked');
      const preview = await core.users.preview({ connectionId, operations });
      expect(preview).toMatchObject({ transactional: true });
      expect(preview.statements).toHaveLength(2);
      const asked = await core.users.apply({ connectionId, operations });
      if (asked.status !== 'needsConfirmation') throw new Error('production asks before a user change');
      const applied = await core.users.apply({ connectionId, operations, confirmationToken: asked.token });
      const history = await core.history.search({ connectionId, limit: 500 });
      for (const seen of [preview, asked, applied, entries, history])
        expect(JSON.stringify(seen)).not.toContain(PASSWORD);
      expect(entries.filter((entry) => entry.origin === 'admin')).toHaveLength(2);
    },
    { mockOnly: '5.11' },
  );

  test(
    'apply runs the previewed statements',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const operations = [
        ...create('suite_contract_new'),
        { kind: 'grantRole' as const, role: { name: 'readers' }, member: { name: 'suite_contract_new' } },
      ];
      const { statements } = await core.users.preview({ connectionId, operations });
      const asked = await core.users.apply({ connectionId, operations });
      if (asked.status !== 'needsConfirmation') throw new Error('production asks before a user change');
      expect(asked.statements.map((statement) => statement.sql)).toEqual(statements.map((s) => s.display));
      await expect(
        core.users.apply({ connectionId, operations, confirmationToken: asked.token }),
      ).resolves.toEqual({ status: 'done', executed: statements.length });
      const { items } = await core.users.list({ connectionId });
      expect(items.find((p) => p.name === 'suite_contract_new')?.memberOf.map((m) => m.role)).toEqual([
        'readers',
      ]);
    },
    { mockOnly: '5.11' },
  );

  test('SQLite has no users or roles: every method answers UNSUPPORTED', async ({ core, target }) => {
    const connectionId = await openSqlite(core, target);
    const operations = create('suite_contract_sqlite');
    for (const call of [
      () => core.users.list({ connectionId }),
      () => core.users.privileges({ connectionId }),
      () => core.users.preview({ connectionId, operations }),
      () => core.users.apply({ connectionId, operations }),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  test(
    'a failed apply reports how far it got, and no password: nothing on Postgres, what committed on MariaDB',
    async ({ core }) => {
      for (const [fixture, existing, executedStatements] of [
        ['prod-eu', 'postgres', 0],
        ['dev-maria', 'root', 2],
      ] as const) {
        const connectionId = await openFixture(core, fixture);
        await setSafeMode(core, connectionId, 'off');
        const entries: ConsoleEntry[] = [];
        core.on('console.entry', (entry) => entries.push(entry));
        // The second account already exists, so the server refuses it after the first one is made.
        const first = `suite_contract_first_${fixture.replace('-', '_')}`;
        const operations = [...create(first), ...create(existing)];
        const error: unknown = await core.users.apply({ connectionId, operations }).catch((e: unknown) => e);
        expect(error, fixture).toMatchObject({ code: 'QUERY_ERROR', data: { executedStatements } });
        expect(JSON.stringify(error)).not.toContain(PASSWORD);
        expect(entries.at(-1)).toMatchObject({ origin: 'admin', status: 'error' });
        expect(JSON.stringify(entries)).not.toContain(PASSWORD);
        const listed = (await core.users.list({ connectionId })).items.some((p) => p.name === first);
        expect(listed, fixture).toBe(executedStatements > 0);
      }
    },
    { mockOnly: '5.11' },
  );

  test(
    'on production a revoke asks for the typed name, and a grant asks without it',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const grant = {
        principal: { name: 'readers' },
        privilege: 'CONNECT',
        grantable: false,
        grantor: null,
        object: { kind: 'database' as const, name: 'shop', pattern: null },
      };
      const granting = await core.users.apply({
        connectionId,
        operations: [{ kind: 'grant', grants: [grant] }],
      });
      expect(granting).toMatchObject({ status: 'needsConfirmation', requireTypedName: false });
      const revoking = await core.users.apply({
        connectionId,
        operations: [{ kind: 'revoke', grants: [grant] }],
      });
      expect(revoking).toMatchObject({ status: 'needsConfirmation', requireTypedName: true });
      if (revoking.status !== 'needsConfirmation') throw new Error('expected a confirmation');
      expect(revoking.statements[0]?.classification.reasons).toContain('revokesAccess');
    },
    { mockOnly: '5.11' },
  );

  test(
    'the connection’s own account can’t be dropped or locked out',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      for (const operations of [
        [{ kind: 'dropPrincipal' as const, name: 'shop_ro' }],
        [{ kind: 'alterPrincipal' as const, name: 'shop_ro', patch: { canLogin: false } }],
      ]) {
        await expect(core.users.preview({ connectionId, operations })).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'ownAccount' },
        });
        await expect(core.users.apply({ connectionId, operations })).rejects.toMatchObject({
          data: { reason: 'ownAccount' },
        });
      }
    },
    { mockOnly: '5.11' },
  );

  test(
    'a confirmation for one password never sets another',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const setPassword = (password: string) => [
        { kind: 'setPassword' as const, name: 'shop_app', password },
      ];
      const asked = await core.users.apply({ connectionId, operations: setPassword('first-Password') });
      if (asked.status !== 'needsConfirmation') throw new Error('production asks before a password change');
      await expect(
        core.users.apply({
          connectionId,
          operations: setPassword('second-Password'),
          confirmationToken: asked.token,
        }),
      ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
    },
    { mockOnly: '5.11' },
  );

  test(
    'the list marks the connection’s own account',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const { items, limitedBy } = await core.users.list({ connectionId });
      expect(items.filter((principal) => principal.current).map((principal) => principal.name)).toEqual([
        'shop_ro',
      ]);
      expect(limitedBy).toBeNull();
    },
    { mockOnly: '5.11' },
  );

  test(
    'an account that can’t read the account tables lists only itself, and says why',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'staging-shop');
      const { items, limitedBy } = await core.users.list({ connectionId });
      expect(items.map((principal) => [principal.name, principal.host, principal.current])).toEqual([
        ['shop_app', '%', true],
      ]);
      expect(limitedBy).toBe('SELECT on mysql.user');
      const { items: grants } = await core.users.privileges({ connectionId });
      expect(grants.every((grant) => grant.principal.name === 'shop_app')).toBe(true);
    },
    { mockOnly: '5.11' },
  );

  test(
    'each previewed statement names its operation, and a password shows as a mask that isn’t SQL',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const operations = [
        ...create('suite_contract_indexed'),
        {
          kind: 'dropPrincipal' as const,
          name: 'suite_contract_indexed',
          reassignTo: 'postgres',
          dropOwned: true,
        },
      ];
      const { statements } = await core.users.preview({ connectionId, operations });
      expect(statements.map((statement) => statement.operation)).toEqual([0, 1, 2, 2, 2]);
      expect(statements[0]?.display).toContain(PASSWORD_MASK);
      expect(statements[1]?.display).toContain(PASSWORD_MASK);
    },
    { mockOnly: '5.11' },
  );

  test(
    'apply on readOnly is rejected',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      await setSafeMode(core, connectionId, 'readOnly');
      await expect(
        core.users.apply({ connectionId, operations: create('suite_contract_ro') }),
      ).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
    },
    { mockOnly: '5.11' },
  );
});
