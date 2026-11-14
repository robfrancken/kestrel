import { GRANTS_PER_OPERATION_MAX, type PrivilegeGrant, type SecurityOperation } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  appliedChangeIds,
  cellKey,
  operationsOf,
  principalKey,
  stage,
  stageDrop,
  unstage,
  type StagedChange,
} from '../composables/changes';
import { createSecretBox } from '../composables/secrets';

// The staged changes of a tab (WP 5.11 plan §2.9): one per thing changed, a newer one replacing it, a drop taking
// the account's others with it, and the operations sent in apply order with their passwords filled in at the last
// moment from the secret box.

const app = { name: 'app' };
const object: PrivilegeGrant['object'] = { kind: 'database', name: 'shop', pattern: null };
const grantChange = (privilege: string, kind: 'grant' | 'revoke' = 'grant') => ({
  key: cellKey(app, object, privilege),
  principals: [principalKey(app)],
  op: {
    kind,
    grants: [{ principal: app, privilege, grantable: false, grantor: null, object }],
  } satisfies SecurityOperation,
  secretId: null,
});

describe('stage and unstage', () => {
  it('replaces a change for the same thing, and drops the secret it held', () => {
    const box = createSecretBox();
    const first = box.put('first-Password');
    let changes = stage(
      [],
      {
        key: 'password:app',
        principals: [principalKey(app)],
        op: { kind: 'setPassword', name: 'app', password: '' },
        secretId: first,
      },
      box,
    );
    const second = box.put('second-Password');
    changes = stage(
      changes,
      {
        key: 'password:app',
        principals: [principalKey(app)],
        op: { kind: 'setPassword', name: 'app', password: '' },
        secretId: second,
      },
      box,
    );
    expect(changes).toHaveLength(1);
    expect(box.get(first)).toBeUndefined();
    expect(box.get(second)).toBe('second-Password');
    changes = unstage(changes, changes[0]?.id ?? '', box);
    expect(changes).toEqual([]);
    expect(box.size).toBe(0);
  });

  it('takes the dropped account’s other changes with the drop', () => {
    const box = createSecretBox();
    let changes: StagedChange[] = stage([], grantChange('SELECT'), box);
    changes = stage(
      changes,
      {
        key: 'alter:bob',
        principals: [principalKey({ name: 'bob' })],
        op: { kind: 'alterPrincipal', name: 'bob', patch: { canLogin: false } },
        secretId: null,
      },
      box,
    );
    changes = stageDrop(changes, { kind: 'dropPrincipal', name: 'app' }, box);
    expect(changes.map((change) => change.op.kind)).toEqual(['alterPrincipal', 'dropPrincipal']);
  });
});

describe('operationsOf', () => {
  it('sends the operations in apply order, grants merged, with passwords filled in', () => {
    const box = createSecretBox();
    const secret = box.put('Tr0ub4dor&3');
    let changes: StagedChange[] = [];
    changes = stage(
      changes,
      { key: 'drop:old', principals: [], op: { kind: 'dropPrincipal', name: 'old' }, secretId: null },
      box,
    );
    changes = stage(changes, grantChange('SELECT', 'revoke'), box);
    changes = stage(changes, grantChange('INSERT'), box);
    changes = stage(changes, grantChange('UPDATE'), box);
    changes = stage(
      changes,
      {
        key: 'create:app',
        principals: [principalKey(app)],
        op: {
          kind: 'createPrincipal',
          principal: { name: 'app', kind: 'user', canLogin: true, attributes: {}, password: '' },
        },
        secretId: secret,
      },
      box,
    );
    const { operations, sources } = operationsOf(changes, box);
    expect(operations.map((op) => op.kind)).toEqual(['createPrincipal', 'grant', 'revoke', 'dropPrincipal']);
    expect(operations[0]).toMatchObject({ principal: { password: 'Tr0ub4dor&3' } });
    expect(operations[1]).toMatchObject({ grants: [{ privilege: 'INSERT' }, { privilege: 'UPDATE' }] });
    expect(sources[1]).toHaveLength(2);
    // The changes themselves never hold the password.
    expect(JSON.stringify(changes)).not.toContain('Tr0ub4dor');
  });

  it('splits grants into operations of at most GRANTS_PER_OPERATION_MAX', () => {
    const box = createSecretBox();
    let changes: StagedChange[] = [];
    for (let i = 0; i < GRANTS_PER_OPERATION_MAX + 1; i++) {
      const on: PrivilegeGrant['object'] = { kind: 'database', name: `db${i}`, pattern: null };
      changes = stage(
        changes,
        {
          key: cellKey(app, on, 'SELECT'),
          principals: [principalKey(app)],
          op: {
            kind: 'grant',
            grants: [{ principal: app, privilege: 'SELECT', grantable: false, grantor: null, object: on }],
          },
          secretId: null,
        },
        box,
      );
    }
    const { operations } = operationsOf(changes, box);
    expect(operations.map((op) => (op.kind === 'grant' ? op.grants.length : 0))).toEqual([
      GRANTS_PER_OPERATION_MAX,
      1,
    ]);
  });

  it('refuses to send a password the box no longer has', () => {
    const box = createSecretBox();
    const secret = box.put('Tr0ub4dor&3');
    const changes = stage(
      [],
      {
        key: 'password:app',
        principals: [],
        op: { kind: 'setPassword', name: 'app', password: '' },
        secretId: secret,
      },
      box,
    );
    box.clear();
    expect(() => operationsOf(changes, box)).toThrow(/password/i);
  });
});

describe('appliedChangeIds', () => {
  it('names the changes whose statements all ran', () => {
    // Operation 0 has two statements, 1 has one, 2 has two: three ran.
    expect(appliedChangeIds([['a'], ['b', 'c'], ['d']], [0, 0, 1, 2, 2], 3)).toEqual(['a', 'b', 'c']);
    expect(appliedChangeIds([['a'], ['b']], [0, 1], 0)).toEqual([]);
  });
});
