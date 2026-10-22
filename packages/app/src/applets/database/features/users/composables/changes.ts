import {
  GRANTS_PER_OPERATION_MAX,
  type PrincipalRef,
  type PrivilegeGrant,
  type SecurityOperation,
} from '@suite/contracts';

import type { SecretBox } from './secrets';

// A tab's staged changes (WP 5.11 plan §2.9): one per thing changed (`key`), a newer one replacing it, a drop taking
// the account's other changes with it. A change's operation never holds a password: it holds `''` and the id of the
// password in the tab's secret box, and operationsOf fills it in only when the operations go to the core. The
// operations go in apply order (creates, alters, memberships, grants, settings, passwords, revokes, membership
// revokes, drops), consecutive grants and revokes merged into operations of at most GRANTS_PER_OPERATION_MAX.

export interface StagedChange {
  id: string;
  /** What the change is about: a newer change with the same key replaces it. */
  key: string;
  /** The accounts it acts on (principalKey), so a drop can take the account's other changes with it. */
  principals: string[];
  op: SecurityOperation;
  /** The id of its password in the secret box, for a create or a new password. */
  secretId: string | null;
}

export type NewChange = Omit<StagedChange, 'id'>;

export const principalKey = (ref: { name: string; host?: string | null | undefined }): string =>
  JSON.stringify([ref.name, ref.host ?? null]);

/** A grant target with only the fields that name it, in a fixed order. */
export function targetKey(object: PrivilegeGrant['object']): unknown {
  if (object.kind === 'object') return ['object', object.ref.database, object.ref.schema, object.ref.name];
  return [
    object.kind,
    object.name,
    object.pattern,
    object.kind === 'schema' ? (object.database ?? null) : null,
  ];
}

/** A membership: a newer grant or revoke of it replaces the staged one. */
export const membershipKey = (role: PrincipalRef, member: PrincipalRef): string =>
  JSON.stringify(['member', principalKey(role), principalKey(member)]);

/** One setting of an account. */
export const settingKey = (account: PrincipalRef, parameter: string): string =>
  JSON.stringify(['setting', principalKey(account), parameter]);

/** One matrix cell: an account, a target and a privilege. */
export const cellKey = (
  principal: PrincipalRef,
  object: PrivilegeGrant['object'],
  privilege: string,
): string => JSON.stringify(['cell', principalKey(principal), targetKey(object), privilege]);

const ORDER: SecurityOperation['kind'][] = [
  'createPrincipal',
  'alterPrincipal',
  'grantRole',
  'grant',
  'setConfig',
  'setPassword',
  'revoke',
  'revokeRole',
  'dropPrincipal',
];

/** `changes` without the one `id` names, its password dropped from the box. */
export function unstage(changes: readonly StagedChange[], id: string, box: SecretBox): StagedChange[] {
  for (const change of changes) if (change.id === id && change.secretId !== null) box.drop(change.secretId);
  return changes.filter((change) => change.id !== id);
}

/** `changes` with `change` staged, replacing any with the same key. */
export function stage(changes: readonly StagedChange[], change: NewChange, box: SecretBox): StagedChange[] {
  const replaced = changes.find((found) => found.key === change.key);
  const kept = replaced ? unstage(changes, replaced.id, box) : [...changes];
  return [...kept, { ...change, id: crypto.randomUUID() }];
}

/** `changes` with an account's drop staged, and every other change to that account gone. */
export function stageDrop(
  changes: readonly StagedChange[],
  op: Extract<SecurityOperation, { kind: 'dropPrincipal' }>,
  box: SecretBox,
): StagedChange[] {
  const account = principalKey(op);
  let kept = [...changes];
  for (const change of changes) if (change.principals.includes(account)) kept = unstage(kept, change.id, box);
  return stage(kept, { key: `drop:${account}`, principals: [account], op, secretId: null }, box);
}

/** The change's operation with its password filled in from the box. */
function withPassword(change: StagedChange, box: SecretBox): SecurityOperation {
  if (change.secretId === null) return change.op;
  const password = box.get(change.secretId);
  if (password === undefined) throw new Error('A staged password is no longer held: set it again.');
  if (change.op.kind === 'setPassword') return { ...change.op, password };
  if (change.op.kind === 'createPrincipal')
    return { ...change.op, principal: { ...change.op.principal, password } };
  return change.op;
}

/** The operations to send, in apply order, and the ids of the changes each one came from. */
export function operationsOf(
  changes: readonly StagedChange[],
  box: SecretBox,
): { operations: SecurityOperation[]; sources: string[][] } {
  const ordered = [...changes].sort((a, b) => ORDER.indexOf(a.op.kind) - ORDER.indexOf(b.op.kind));
  const operations: SecurityOperation[] = [];
  const sources: string[][] = [];
  for (const change of ordered) {
    const op = withPassword(change, box);
    const last = operations.at(-1);
    if (
      (op.kind === 'grant' || op.kind === 'revoke') &&
      last?.kind === op.kind &&
      last.grants.length + op.grants.length <= GRANTS_PER_OPERATION_MAX
    ) {
      last.grants.push(...op.grants);
      sources.at(-1)?.push(change.id);
      continue;
    }
    operations.push(op.kind === 'grant' || op.kind === 'revoke' ? { ...op, grants: [...op.grants] } : op);
    sources.push([change.id]);
  }
  return { operations, sources };
}

/**
 * The changes whose statements all ran, after a batch stopped part-way: `operationOf[i]` is the operation of
 * statement i (from the preview), and the first `executed` statements ran.
 */
export function appliedChangeIds(
  sources: readonly string[][],
  operationOf: readonly number[],
  executed: number,
): string[] {
  const last = new Map<number, number>();
  operationOf.forEach((operation, index) => last.set(operation, index));
  return sources.flatMap((ids, operation) => {
    const end = last.get(operation);
    return end !== undefined && end < executed ? ids : [];
  });
}
