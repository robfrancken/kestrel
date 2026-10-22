import { afterEach, describe, expect, it } from 'vitest';

import { securityDisplay } from '../src/runtime/users';
import { ids, open, setup } from './helpers';

// users.* in the mock (WP 5.11 PR 5): an attribute change shows the statement the drivers write, so the review in
// `pnpm dev:web` has it, and applying it changes only the attributes it names.

let close: (() => void) | null = null;
afterEach(() => {
  close?.();
  close = null;
});

describe('an attribute change', () => {
  it('shows one ALTER ROLE on Postgres, LOGIN with the attributes, as the driver writes it', () => {
    const op = {
      kind: 'alterPrincipal' as const,
      name: 'shop_app',
      patch: {
        canLogin: false,
        attributes: { createdb: true, superuser: false, connectionLimit: 5, validUntil: null },
      },
    };
    expect(securityDisplay('postgres', op)).toEqual([
      `ALTER ROLE "shop_app" WITH NOLOGIN NOSUPERUSER CREATEDB CONNECTION LIMIT 5 VALID UNTIL 'infinity'`,
    ]);
  });

  it('shows the resource limits and the password lifetime on MySQL', () => {
    const op = {
      kind: 'alterPrincipal' as const,
      name: 'shop_app',
      host: '%',
      patch: { attributes: { maxQueriesPerHour: 100, maxUserConnections: null, passwordLifetimeDays: 90 } },
    };
    expect(securityDisplay('mysql', op)).toEqual([
      `ALTER USER 'shop_app'@'%' WITH MAX_QUERIES_PER_HOUR 100 MAX_USER_CONNECTIONS 0`,
      `ALTER USER 'shop_app'@'%' PASSWORD EXPIRE INTERVAL 90 DAY`,
    ]);
  });

  it('keeps the attributes it doesn’t name when applied', async () => {
    const mock = setup();
    close = mock.close;
    await open(mock.core, ids.devMaria);
    const change = {
      connectionId: ids.devMaria,
      operations: [
        {
          kind: 'alterPrincipal' as const,
          name: 'shop_app',
          host: '%',
          patch: { attributes: { maxQueriesPerHour: 100 } },
        },
      ],
    };
    // A new limit narrows the account, so the gate asks first.
    const asked = await mock.core.users.apply(change);
    if (asked.status !== 'needsConfirmation') throw new Error('expected the gate to ask');
    expect(await mock.core.users.apply({ ...change, confirmationToken: asked.token })).toEqual({
      status: 'done',
      executed: 1,
    });
    const { items } = await mock.core.users.list({ connectionId: ids.devMaria });
    expect(items.find((principal) => principal.name === 'shop_app')?.attributes).toEqual({
      plugin: 'caching_sha2_password',
      maxQueriesPerHour: 100,
    });
  });
});
