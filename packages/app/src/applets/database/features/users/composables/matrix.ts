import type {
  DbPrincipal,
  ObjectRef,
  PrincipalRef,
  PrivilegeGrant,
  PrivilegeLevel,
  SecurityCapabilities,
} from '@suite/contracts';

import { cellKey, principalKey, stage, targetKey, unstage, type StagedChange } from './changes';
import type { SecretBox } from './secrets';

// The privileges matrix (WP 5.11 plan §2.9). By account, its rows are the scopes and objects the driver can grant on
// (its descriptor's levels: the server, the database and its wildcard patterns, the schema and every object in it,
// then each table, view and sequence); by object, its rows are the accounts. A cell says its state: staged first,
// then a direct grant (with the grant option or without), then one through a role the account inherits from, or
// PUBLIC. A toggle stages a grant or a revoke, or unstages one; a bulk toggle grants every cell, or revokes them all
// when all are granted.

export type CellState = 'none' | 'granted' | 'grantable' | 'inherited' | 'stagedGrant' | 'stagedRevoke';

export type RowLabel =
  | { kind: 'server' | 'database' | 'pattern' | 'schema' | 'schemaObjects' | 'object'; name: string }
  | { kind: 'account'; principal: PrincipalRef };

export interface MatrixRow {
  key: string;
  principal: PrincipalRef;
  target: PrivilegeGrant['object'];
  privileges: string[];
  label: RowLabel;
}

export interface MatrixContext {
  grants: readonly PrivilegeGrant[];
  principals: readonly DbPrincipal[];
  changes: readonly StagedChange[];
}

export interface MatrixCell {
  row: MatrixRow;
  privilege: string;
}

/** The level an object's privileges are listed under, or null for an object the matrix doesn't grant on. */
function levelOf(kind: ObjectRef['kind']): PrivilegeLevel | null {
  if (kind === 'table' || kind === 'partition' || kind === 'foreignTable') return 'table';
  if (kind === 'view' || kind === 'materializedView') return 'view';
  if (kind === 'sequence') return 'sequence';
  return null;
}

const privilegesOf = (security: SecurityCapabilities | undefined, level: PrivilegeLevel): string[] =>
  security?.privileges.find((entry) => entry.on === level)?.privileges ?? [];

const sameTarget = (a: PrivilegeGrant['object'], b: PrivilegeGrant['object']): boolean =>
  JSON.stringify(targetKey(a)) === JSON.stringify(targetKey(b));

const samePrincipal = (a: PrincipalRef, b: PrincipalRef): boolean => principalKey(a) === principalKey(b);

/**
 * The grants users.privileges listed for one database, each schema grant naming that database: the contract leaves
 * `database` optional on a schema grant, and the matrix's schema rows name theirs.
 */
export const grantsIn = (grants: PrivilegeGrant[], database: string): PrivilegeGrant[] =>
  grants.map((grant) =>
    grant.object.kind === 'schema' && (grant.object.database ?? null) === null
      ? { ...grant, object: { ...grant.object, database } }
      : grant,
  );

/** The grant target and level of an object the explorer names (a database, a schema or a relation). */
export function targetOf(ref: ObjectRef): { target: PrivilegeGrant['object']; level: PrivilegeLevel } | null {
  if (ref.kind === 'database')
    return { target: { kind: 'database', name: ref.name, pattern: null }, level: 'database' };
  if (ref.kind === 'schema')
    return {
      target: { kind: 'schema', name: ref.name, pattern: null, database: ref.database },
      level: 'schema',
    };
  const level = levelOf(ref.kind);
  return level === null ? null : { target: { kind: 'object', ref }, level };
}

export function accountRows(input: {
  principal: PrincipalRef;
  security: SecurityCapabilities | undefined;
  scope: { database: string | null; schema: string | null };
  objects: readonly ObjectRef[];
  grants: readonly PrivilegeGrant[];
}): MatrixRow[] {
  const { principal, security, scope, objects, grants } = input;
  const rows: MatrixRow[] = [];
  const add = (label: RowLabel, target: PrivilegeGrant['object'], level: PrivilegeLevel): void => {
    const privileges = privilegesOf(security, level);
    if (privileges.length > 0)
      rows.push({ key: JSON.stringify(targetKey(target)), principal, target, privileges, label });
  };
  add({ kind: 'server', name: '' }, { kind: 'global', name: null, pattern: null }, 'global');
  if (scope.database !== null)
    add(
      { kind: 'database', name: scope.database },
      { kind: 'database', name: scope.database, pattern: null },
      'database',
    );
  const patterns = new Set(
    grants.flatMap((grant) =>
      grant.object.kind === 'database' && grant.object.pattern !== null ? [grant.object.pattern] : [],
    ),
  );
  for (const pattern of patterns)
    add({ kind: 'pattern', name: pattern }, { kind: 'database', name: null, pattern }, 'database');
  if (scope.schema !== null) {
    const schema = { kind: 'schema' as const, name: scope.schema, database: scope.database };
    add({ kind: 'schema', name: scope.schema }, { ...schema, pattern: null }, 'schema');
    add({ kind: 'schemaObjects', name: scope.schema }, { ...schema, pattern: '*' }, 'schemaObjects');
  }
  for (const ref of objects) {
    const level = levelOf(ref.kind);
    if (level !== null) add({ kind: 'object', name: ref.name }, { kind: 'object', ref }, level);
  }
  return rows;
}

export function objectRows(input: {
  object: ObjectRef;
  security: SecurityCapabilities | undefined;
  principals: readonly DbPrincipal[];
}): MatrixRow[] {
  const found = targetOf(input.object);
  if (!found) return [];
  const privileges = privilegesOf(input.security, found.level);
  if (privileges.length === 0) return [];
  return input.principals.map((principal) => {
    const ref: PrincipalRef =
      principal.host === null ? { name: principal.name } : { name: principal.name, host: principal.host };
    return {
      key: principalKey(ref),
      principal: ref,
      target: found.target,
      privileges,
      label: { kind: 'account', principal: ref },
    };
  });
}

/** The role, or PUBLIC, through which the account holds the privilege on the target, following inherit. */
function inheritedVia(row: MatrixRow, privilege: string, ctx: MatrixContext): string | null {
  const holds = (name: string): boolean =>
    ctx.grants.some(
      (grant) =>
        grant.principal.name === name &&
        grant.privilege === privilege &&
        sameTarget(grant.object, row.target),
    );
  const byName = new Map(ctx.principals.map((principal) => [principal.name, principal]));
  const seen = new Set<string>();
  const queue = [...(byName.get(row.principal.name)?.memberOf ?? [])];
  while (queue.length > 0) {
    const membership = queue.shift();
    if (!membership || membership.inherit === false || seen.has(membership.role)) continue;
    seen.add(membership.role);
    if (holds(membership.role)) return membership.role;
    queue.push(...(byName.get(membership.role)?.memberOf ?? []));
  }
  // PUBLIC has no host: an account literally named `public` on a server with hosts doesn't match it.
  return ctx.grants.some(
    (grant) =>
      samePrincipal(grant.principal, { name: 'public' }) &&
      grant.privilege === privilege &&
      sameTarget(grant.object, row.target),
  )
    ? 'public'
    : null;
}

export function cellState(
  row: MatrixRow,
  privilege: string,
  ctx: MatrixContext,
): { state: CellState; via: string | null } {
  const key = cellKey(row.principal, row.target, privilege);
  const staged = ctx.changes.find((change) => change.key === key);
  if (staged) return { state: staged.op.kind === 'grant' ? 'stagedGrant' : 'stagedRevoke', via: null };
  const direct = ctx.grants.find(
    (grant) =>
      samePrincipal(grant.principal, row.principal) &&
      grant.privilege === privilege &&
      sameTarget(grant.object, row.target),
  );
  if (direct) return { state: direct.grantable ? 'grantable' : 'granted', via: null };
  const via = inheritedVia(row, privilege, ctx);
  return via === null ? { state: 'none', via: null } : { state: 'inherited', via };
}

function staging(
  changes: readonly StagedChange[],
  cell: MatrixCell,
  kind: 'grant' | 'revoke',
  grantable: boolean,
  box: SecretBox,
) {
  const { row, privilege } = cell;
  return stage(
    changes,
    {
      key: cellKey(row.principal, row.target, privilege),
      principals: [principalKey(row.principal)],
      op: {
        kind,
        grants: [{ principal: row.principal, privilege, grantable, grantor: null, object: row.target }],
      },
      secretId: null,
    },
    box,
  );
}

const GRANTED: ReadonlySet<CellState> = new Set(['granted', 'grantable', 'stagedGrant']);

/** Toggles cells: grants every one, or revokes them all when all are granted; a staged cell goes back as it was. */
export function toggleCells(
  changes: readonly StagedChange[],
  cells: readonly MatrixCell[],
  ctx: MatrixContext,
  box: SecretBox,
): StagedChange[] {
  const states = cells.map((cell) => cellState(cell.row, cell.privilege, { ...ctx, changes }).state);
  const revoke = states.every((state) => GRANTED.has(state));
  let next = [...changes];
  cells.forEach((cell, index) => {
    const state = states[index] ?? 'none';
    const key = cellKey(cell.row.principal, cell.row.target, cell.privilege);
    const staged = next.find((change) => change.key === key);
    if (revoke) {
      if (state === 'stagedGrant' && staged) next = unstage(next, staged.id, box);
      else if (state === 'granted' || state === 'grantable') next = staging(next, cell, 'revoke', false, box);
    } else if (state === 'stagedRevoke' && staged) next = unstage(next, staged.id, box);
    else if (state === 'none' || state === 'inherited') next = staging(next, cell, 'grant', false, box);
  });
  return next;
}

/** Toggles a cell's grant option alone: grants it, revokes it (keeping the privilege), or unstages either. */
export function toggleOption(
  changes: readonly StagedChange[],
  cell: MatrixCell,
  ctx: MatrixContext,
  box: SecretBox,
): StagedChange[] {
  const { state } = cellState(cell.row, cell.privilege, { ...ctx, changes });
  const staged = changes.find(
    (change) => change.key === cellKey(cell.row.principal, cell.row.target, cell.privilege),
  );
  if (staged) return unstage(changes, staged.id, box);
  return state === 'grantable'
    ? staging(changes, cell, 'revoke', true, box)
    : staging(changes, cell, 'grant', true, box);
}
