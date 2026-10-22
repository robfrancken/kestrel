import { suiteError, type PrivilegeGrant, type SecurityOperation } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { withMembers } from '../activity/support';
import { createRole, setupUsers } from './support';

// users.preview and users.apply (WP 5.11 plan §2.4–§2.8, Task 4.5): the dialect's statements, refused when they'd
// lock the connection's own account out; gated as their display text under origin `admin` with the core's risk
// classes and the operations' digest; run on a job session of their own, in one transaction where DDL is
// transactional; recorded with display text and redacted errors; and, on a protected environment, on the timeline.

const PASSWORD = 'Tr0ub4dor&3-horse';
const grant = (privilege = 'SELECT'): PrivilegeGrant => ({
  principal: { name: 'app' },
  privilege,
  grantable: false,
  grantor: null,
  object: { kind: 'database', name: 'postgres', pattern: null },
});
const setPassword = (password = PASSWORD): SecurityOperation => ({
  kind: 'setPassword',
  name: 'app',
  password,
});

/** A setup where `app` exists, on a connection with this environment and the default safe mode. */
async function onEnvironment(
  environment: 'development' | 'production',
  options: Parameters<typeof setupUsers>[0] = {},
) {
  const t = await setupUsers(options);
  t.addRole('app', 'user');
  t.configure({ environment, safeMode: 'default' });
  return t;
}

describe('users.preview', () => {
  it('shows display text with its operations, the warnings and whether it runs in one transaction', async () => {
    const t = await setupUsers();
    const preview = await t.preview([createRole('app', PASSWORD), { kind: 'dropPrincipal', name: 'old' }]);
    expect(preview.statements.map((statement) => statement.operation)).toEqual([0, 1]);
    expect(preview.statements[0]?.display).toContain('<password>');
    expect(JSON.stringify(preview)).not.toContain(PASSWORD);
    expect(preview.transactional).toBe(true);
  });

  it('refuses changes that would lock the connection’s own account out', async () => {
    const t = await setupUsers();
    await expect(t.preview([{ kind: 'dropPrincipal', name: 'alice' }])).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'ownAccount' },
    });
  });

  it('says the saved connection keeps the old password when its own changes', async () => {
    const t = await setupUsers();
    const preview = await t.preview([{ kind: 'setPassword', name: 'alice', password: PASSWORD }]);
    expect(preview.warnings).toContain(
      'The saved connection still uses the old password: update it in the connection’s settings.',
    );
  });
});

describe('users.apply and the gate', () => {
  it('asks on production for a grant without the typed name, and for a revoke with it', async () => {
    const t = await onEnvironment('production');
    const granting = await t.apply([{ kind: 'grant', grants: [grant()] }]);
    expect(granting).toMatchObject({ status: 'needsConfirmation', requireTypedName: false });
    const revoking = await t.apply([{ kind: 'revoke', grants: [grant()] }]);
    expect(revoking).toMatchObject({ status: 'needsConfirmation', requireTypedName: true });
    if (revoking.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    expect(revoking.statements[0]?.classification).toMatchObject({
      destructive: true,
      reasons: ['revokesAccess'],
    });
    expect(await t.apply([{ kind: 'revoke', grants: [grant()] }], revoking.token)).toEqual({
      status: 'done',
      executed: 1,
    });
  });

  it('applies a grant at once on development, and asks for a drop', async () => {
    const t = await onEnvironment('development');
    expect(await t.apply([{ kind: 'grant', grants: [grant()] }])).toEqual({ status: 'done', executed: 1 });
    expect(await t.apply([{ kind: 'dropPrincipal', name: 'app' }])).toMatchObject({
      status: 'needsConfirmation',
    });
  });

  it('is rejected at readOnly', async () => {
    const t = await setupUsers();
    t.configure({ safeMode: 'readOnly' });
    await expect(t.apply([createRole('app')])).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });

  it('confirms only these operations, with these passwords', async () => {
    const t = await onEnvironment('production');
    const asked = await t.apply([setPassword('first-Password')]);
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    // The same display text, another password: the token doesn't cover it.
    await expect(t.apply([setPassword('second-Password')], asked.token)).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    const again = await t.apply([setPassword('first-Password')]);
    if (again.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    await expect(t.apply([{ kind: 'dropPrincipal', name: 'app' }], again.token)).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    const last = await t.apply([setPassword('first-Password')]);
    if (last.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    expect(await t.apply([setPassword('first-Password')], last.token)).toEqual({
      status: 'done',
      executed: 1,
    });
  });

  it('refuses the connection’s own account before anything runs', async () => {
    const t = await setupUsers();
    await expect(
      t.apply([createRole('fresh'), { kind: 'dropPrincipal', name: 'alice' }]),
    ).rejects.toMatchObject({
      data: { reason: 'ownAccount' },
    });
    expect(t.fake.server.principals.has('fresh')).toBe(false);
  });
});

describe('users.apply on its own session', () => {
  it('runs in one transaction where DDL is transactional, and reports none applied when one fails', async () => {
    const t = await setupUsers();
    const error: unknown = await t
      .apply([createRole('first'), createRole('postgres')])
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', data: { executedStatements: 0 } });
    const admin = t.consoleEntries('admin').map((entry) => entry.sql.split('\n')[0]);
    expect(admin[0]).toBe('BEGIN');
    expect(admin.at(-1)).toBe('ROLLBACK');
  });

  it('otherwise runs each statement on its own, and reports what stayed applied', async () => {
    const t = await setupUsers({
      descriptor: withMembers((fake) => ({
        capabilitiesFor: (server) => ({
          ...fake.descriptor.capabilitiesFor(server),
          transactionalDdl: false,
        }),
      })),
    });
    const error: unknown = await t
      .apply([createRole('one'), createRole('two'), createRole('postgres')])
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', data: { executedStatements: 2 } });
    expect(t.consoleEntries('admin').some((entry) => entry.sql === 'BEGIN')).toBe(false);
    expect((await t.preview([createRole('three')])).transactional).toBe(false);
  });

  it('runs on a job session of its own, closed afterwards', async () => {
    const t = await setupUsers();
    const before = t.fake.server.openSessions();
    expect(await t.apply([createRole('app')])).toEqual({ status: 'done', executed: 1 });
    const keys = new Set(t.consoleEntries('admin').map((entry) => entry.sessionKey));
    expect([...keys]).toEqual([expect.stringMatching(/^job:users:[0-9a-f]{24}$/)]);
    expect(t.fake.server.openSessions()).toBe(before);
  });

  it('refuses a second apply of the same batch while the first runs', async () => {
    const t = await setupUsers({ fake: { latencyMs: 50 } });
    const ops = [createRole('slow')];
    const [first, second] = await Promise.allSettled([t.apply(ops), t.apply(ops)]);
    expect(first).toMatchObject({ status: 'fulfilled', value: { status: 'done' } });
    expect(second).toMatchObject({
      status: 'rejected',
      reason: { code: 'INVALID_INPUT', data: { reason: 'inProgress' } },
    });
  });

  it('invalidates the schema when a drop reassigns or drops what the role owns', async () => {
    const t = await setupUsers();
    t.addRole('owner');
    await t.apply([{ kind: 'dropPrincipal', name: 'owner', reassignTo: 'postgres' }]);
    const invalidated = t.events
      .of('schema.invalidated')
      .map(({ payload }) => payload as { connectionId: string });
    expect(invalidated.map((payload) => payload.connectionId)).toEqual(['conn-1']);
  });

  it('logs the display text, and an error without the password', async () => {
    const t = await setupUsers();
    t.addRole('app', 'user');
    t.fake.server.failures.execute = (sql) =>
      sql.includes('PASSWORD') ? suiteError('QUERY_ERROR', `syntax error near '${PASSWORD}'`) : null;
    const error: unknown = await t.apply([setPassword()]).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', message: "syntax error near '[redacted]'" });
    const entry = t.consoleEntries('admin').find((found) => found.sql.includes('<password>'));
    expect(entry).toMatchObject({ status: 'error', error: "syntax error near '[redacted]'" });
    expect(JSON.stringify(t.events.sent)).not.toContain(PASSWORD);
  });
});

describe('review of #232', () => {
  it('confirms under a purpose of its own, so no other path’s token redeems it (item 4)', async () => {
    const t = await onEnvironment('production');
    const purposes: unknown[] = [];
    const check = t.deps.safety.check.bind(t.deps.safety);
    t.deps.safety = {
      ...t.deps.safety,
      check: (input) => {
        purposes.push(input.purpose);
        return check(input);
      },
    };
    await t.apply([{ kind: 'grant', grants: [grant()] }]);
    expect(purposes).toEqual(['usersApply']);
  });
});

describe('users.apply on the timeline', () => {
  it('records one structure change for each protected environment, with counts and names only', async () => {
    const t = await setupUsers();
    const timeline = await t.linkedProject();
    const ops: SecurityOperation[] = [
      createRole('app', PASSWORD),
      { kind: 'grant', grants: [grant(), grant('CREATE')] },
      { kind: 'revoke', grants: [grant('TEMPORARY')] },
    ];
    let result = await t.handlerApply(ops);
    if (result && 'token' in result) result = await t.handlerApply(ops, result.token);
    expect(result).toEqual({ status: 'done', executed: 4 });
    const events = timeline();
    expect(events).toEqual([
      expect.objectContaining({
        environmentKey: 'production',
        applet: 'database',
        kind: 'structureChange',
        outcome: 'ok',
        summary: 'Accounts: created 1, granted 2 privileges, revoked 1 privilege (4 statements)',
        targetRef: 'conn-1',
        data: {
          operations: [
            { kind: 'createPrincipal', count: 1 },
            { kind: 'grant', count: 1 },
            { kind: 'revoke', count: 1 },
          ],
          principals: ['app'],
          statements: 4,
        },
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain(PASSWORD);
  });

  it('records a batch that stopped part-way, with what stayed applied (review of #232, item 5)', async () => {
    const t = await setupUsers({
      descriptor: withMembers((fake) => ({
        capabilitiesFor: (server) => ({
          ...fake.descriptor.capabilitiesFor(server),
          transactionalDdl: false,
        }),
      })),
    });
    const timeline = await t.linkedProject();
    const ops = [createRole('one'), createRole('two'), createRole('postgres')];
    const attempt = async (token?: string): Promise<unknown> => {
      const result: unknown = await Promise.resolve(t.handlerApply(ops, token)).catch(
        (error: unknown) => error,
      );
      return result && typeof result === 'object' && 'token' in result && typeof result.token === 'string'
        ? attempt(result.token)
        : result;
    };
    expect(await attempt()).toMatchObject({ code: 'QUERY_ERROR', data: { executedStatements: 2 } });
    expect(timeline()).toEqual([
      expect.objectContaining({
        environmentKey: 'production',
        kind: 'structureChange',
        outcome: 'failed',
        summary: 'Accounts: a batch stopped part-way: 2 statements stayed applied',
      }),
    ]);
  });
});
