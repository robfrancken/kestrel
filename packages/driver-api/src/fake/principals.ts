import { suiteError, type PrivilegeGrant, type SecurityOperation } from '@suite/contracts';

import type { FakePrincipal, FakeServer } from './server';

// What the fake engine does with a security operation (WP 4.1): its roles and grants are server-wide, like Postgres
// roles, and outside transactions.

const missing = (name: string) =>
  suiteError('QUERY_ERROR', `role "${name}" does not exist`, { engineCode: '42704' });

function principal(server: FakeServer, name: string): FakePrincipal {
  const found = server.principals.get(name);
  if (!found) throw missing(name);
  return found;
}

const sameGrant = (a: PrivilegeGrant, b: PrivilegeGrant): boolean =>
  a.principal === b.principal &&
  a.privilege === b.privilege &&
  JSON.stringify(a.object) === JSON.stringify(b.object);

/** Applies one operation to the server's roles and grants. */
export function applySecurity(server: FakeServer, op: SecurityOperation): void {
  switch (op.kind) {
    case 'createPrincipal': {
      const { name, kind, canLogin, attributes, password } = op.principal;
      if (server.principals.has(name))
        throw suiteError('QUERY_ERROR', `role "${name}" already exists`, { engineCode: '42710' });
      server.principals.set(name, {
        name,
        kind,
        canLogin,
        attributes: { ...attributes },
        memberOf: [],
        hasPassword: password !== undefined,
        config: new Map(),
      });
      return;
    }
    case 'alterPrincipal': {
      const found = principal(server, op.name);
      const { name, kind, canLogin, attributes, password } = op.patch;
      if (kind !== undefined) found.kind = kind;
      if (canLogin !== undefined) found.canLogin = canLogin;
      if (attributes !== undefined) found.attributes = { ...found.attributes, ...attributes };
      if (password !== undefined) found.hasPassword = true;
      if (name !== undefined && name !== op.name) {
        if (server.principals.has(name))
          throw suiteError('QUERY_ERROR', `role "${name}" already exists`, { engineCode: '42710' });
        server.principals.delete(op.name);
        found.name = name;
        server.principals.set(name, found);
      }
      return;
    }
    case 'dropPrincipal': {
      principal(server, op.name);
      server.principals.delete(op.name);
      for (let i = server.grants.length - 1; i >= 0; i--)
        if (server.grants[i]?.principal === op.name) server.grants.splice(i, 1);
      for (const other of server.principals.values())
        other.memberOf = other.memberOf.filter((member) => member.role !== op.name);
      return;
    }
    case 'grant':
    case 'revoke':
      for (const grant of op.grants) {
        principal(server, grant.principal);
        const at = server.grants.findIndex((existing) => sameGrant(existing, grant));
        if (op.kind === 'grant' && at < 0) server.grants.push(structuredClone(grant));
        if (op.kind === 'revoke' && at >= 0) server.grants.splice(at, 1);
      }
      return;
    case 'grantRole':
    case 'revokeRole': {
      principal(server, op.role);
      const member = principal(server, op.member);
      member.memberOf = member.memberOf.filter((entry) => entry.role !== op.role);
      if (op.kind === 'grantRole')
        member.memberOf.push({
          role: op.role,
          admin: op.admin ?? false,
          inherit: op.inherit ?? true,
          set: op.set ?? true,
        });
      return;
    }
    case 'setPassword':
      principal(server, op.name).hasPassword = true;
      return;
    case 'setConfig': {
      const found = principal(server, op.name);
      if (op.value === null) found.config.delete(op.parameter);
      else found.config.set(op.parameter, op.value);
      return;
    }
  }
}
