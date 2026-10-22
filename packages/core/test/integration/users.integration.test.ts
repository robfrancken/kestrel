import { randomBytes } from 'node:crypto';

import { DbPrincipalListSchema, type SecurityOperation } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { silentLogger } from '#core/index';
import { applySecurity, previewSecurity } from '#core/users/apply';
import { listPrincipals } from '#core/users/list';
import type { UsersDeps } from '#core/users/methods';
import { listPrivileges } from '#core/users/privileges';

import { liveDatabase, server } from './live';

// Users and privileges through the core against real servers (WP 5.11 plan, Task 4.6; needs pnpm test:env:up, so it
// runs in the daily dev run). On a production connection: a batch that creates a login role with a password, grants
// to it and makes it a member asks once and applies with the token (USR-1); a revoke asks for the typed name; the
// connection's own account is refused (USR-4); a failing batch reports what stayed applied for each engine; and no
// password reaches an event (USR-2). A server whose driver doesn't write security DDL yet (MySQL and MariaDB until
// PR 3) is skipped.

const signal = (): AbortSignal => new AbortController().signal;

describe.each(['pg14', 'pg18', 'mysql84', 'mariadb118'] as const)('users and privileges on %s', (name) => {
  let live: Awaited<ReturnType<typeof liveDatabase>>;
  let deps: UsersDeps;
  const suffix = randomBytes(4).toString('hex');
  // Accounts are server-wide, so their names are unique to the run (04 §2.4).
  const app = `suite_core_app_${suffix}`;
  const readers = `suite_core_readers_${suffix}`;
  const password = `Core-${suffix}-pw`;
  const connectionId = 'db';

  const supported = () =>
    live.internals.connections.ready(connectionId).capabilities?.features?.includes('securityDdl') ?? false;
  const environment = (tag: 'production' | 'development', safeMode: 'default' | 'off' = 'default'): void => {
    const config = live.store.connections.get(connectionId);
    if (!config) throw new Error('expected the connection');
    live.store.connections.save({ ...config, environment: tag, safeMode });
  };
  /** Applies, confirming once when the gate asks. */
  async function confirmed(operations: SecurityOperation[]) {
    const asked = await applySecurity(deps, { connectionId, operations }, signal());
    if (asked.status !== 'needsConfirmation') return asked;
    return applySecurity(deps, { connectionId, operations, confirmationToken: asked.token }, signal());
  }
  const hosted = () =>
    live.internals.connections.ready(connectionId).capabilities?.security?.hosts ? { host: '%' } : {};

  beforeAll(async () => {
    live = await liveDatabase(server(name));
    await live.internals.connections.session(connectionId, 'tab:t1');
    deps = {
      safety: live.runtime.safety,
      store: live.store,
      logger: silentLogger,
      events: live.events,
      connections: live.internals.connections,
      protection: live.internals.protection,
    };
  });
  afterAll(async () => {
    if (supported()) {
      environment('development', 'off');
      for (const name of [app, readers])
        await applySecurity(
          deps,
          { connectionId, operations: [{ kind: 'dropPrincipal', name, ...hosted() }] },
          signal(),
        ).catch(() => undefined);
    }
    await live.cleanup();
  });

  it('applies a batch on production once confirmed, and lists it (USR-1)', async (test) => {
    if (!supported()) test.skip('the driver writes no security DDL yet');
    environment('production');
    const operations: SecurityOperation[] = [
      {
        kind: 'createPrincipal',
        principal: { name: readers, ...hosted(), kind: 'role', canLogin: false, attributes: {} },
      },
      {
        kind: 'createPrincipal',
        principal: { name: app, ...hosted(), kind: 'user', canLogin: true, attributes: {}, password },
      },
      { kind: 'grantRole', role: { name: readers, ...hosted() }, member: { name: app, ...hosted() } },
    ];
    const preview = await previewSecurity(deps, { connectionId, operations }, signal());
    expect(JSON.stringify(preview)).not.toContain(password);
    expect(await confirmed(operations)).toMatchObject({ status: 'done' });
    const listed = await listPrincipals(deps, { connectionId }, signal());
    expect(DbPrincipalListSchema.safeParse(listed).success).toBe(true);
    expect(listed.items.find((principal) => principal.name === app)?.memberOf.map((m) => m.role)).toEqual([
      readers,
    ]);
    expect(listed.items.filter((principal) => principal.current)).toHaveLength(1);
    expect(JSON.stringify(live.events.sent)).not.toContain(password);
  });

  it('asks for the typed name to revoke on production, and refuses the connection’s own account (USR-4)', async (test) => {
    if (!supported()) test.skip('the driver writes no security DDL yet');
    environment('production');
    const revoke: SecurityOperation = {
      kind: 'revokeRole',
      role: { name: readers, ...hosted() },
      member: { name: app, ...hosted() },
    };
    expect(await applySecurity(deps, { connectionId, operations: [revoke] }, signal())).toMatchObject({
      status: 'needsConfirmation',
      requireTypedName: true,
    });
    const own = (await listPrincipals(deps, { connectionId }, signal())).items.find(
      (principal) => principal.current,
    );
    if (!own) throw new Error('expected the connection’s own account');
    await expect(
      applySecurity(
        deps,
        {
          connectionId,
          operations: [{ kind: 'dropPrincipal', name: own.name, ...(own.host ? { host: own.host } : {}) }],
        },
        signal(),
      ),
    ).rejects.toMatchObject({ data: { reason: 'ownAccount' } });
  });

  it('reports what stayed applied when a batch fails part-way, and no password', async (test) => {
    if (!supported()) test.skip('the driver writes no security DDL yet');
    environment('development', 'off');
    const transactional =
      live.internals.connections.ready(connectionId).capabilities?.transactionalDdl === true;
    const extra = `suite_core_extra_${suffix}`;
    const error: unknown = await applySecurity(
      deps,
      {
        connectionId,
        operations: [
          {
            kind: 'createPrincipal',
            principal: { name: extra, ...hosted(), kind: 'role', canLogin: false, attributes: {} },
          },
          // It exists already: the server refuses it.
          {
            kind: 'createPrincipal',
            principal: { name: app, ...hosted(), kind: 'user', canLogin: true, attributes: {}, password },
          },
        ],
      },
      signal(),
    ).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', data: { executedStatements: transactional ? 0 : 1 } });
    expect(JSON.stringify(error)).not.toContain(password);
    const listed = (await listPrincipals(deps, { connectionId }, signal())).items.some(
      (p) => p.name === extra,
    );
    expect(listed).toBe(!transactional);
    if (listed)
      await applySecurity(
        deps,
        { connectionId, operations: [{ kind: 'dropPrincipal', name: extra, ...hosted() }] },
        signal(),
      );
  });

  it('lists the grants it made, scoped to the account', async (test) => {
    if (!supported()) test.skip('the driver writes no security DDL yet');
    environment('development', 'off');
    // A database-level privilege each engine has: Postgres CONNECT, MySQL and MariaDB SELECT on `db`.*.
    const privilege = 'host' in hosted() ? 'SELECT' : 'CONNECT';
    expect(
      await confirmed([
        {
          kind: 'grant',
          grants: [
            {
              principal: { name: readers, ...hosted() },
              privilege,
              grantable: false,
              grantor: null,
              object: { kind: 'database', name: live.database, pattern: null },
            },
          ],
        },
      ]),
    ).toMatchObject({ status: 'done' });
    const { items } = await listPrivileges(
      deps,
      { connectionId, principal: { name: readers, ...hosted() } },
      signal(),
    );
    expect(items.every((grant) => grant.principal.name === readers)).toBe(true);
    expect(items.some((grant) => grant.privilege === privilege && grant.object.kind === 'database')).toBe(
      true,
    );
  });
});
