import {
  suiteError,
  type PrincipalRef,
  type SecurityCapabilities,
  type SecurityOperation,
} from '@suite/contracts';

import { operationRisk } from './classify';
import { sameAccount } from './methods';

// The connection's own account (WP 5.11 plan §2.7, Q11 (a)): no change to it that §2.5 calls destructive, but a new
// password, so the connection can always sign in and manage accounts again. A new password is allowed, with a
// warning that the saved connection still has the old one. Where accounts have hosts, a missing host is `%`.

const ownAccount = () =>
  suiteError('INVALID_INPUT', "These changes would lock this connection's own account out.", {
    hint: 'Use another account to change it.',
    data: { reason: 'ownAccount' },
  });

/** The accounts an operation acts on, for the check: grantees of a revoke, the member of a role revoke. */
function targets(op: SecurityOperation): PrincipalRef[] {
  switch (op.kind) {
    case 'alterPrincipal':
    case 'dropPrincipal':
    case 'setPassword':
      return [{ name: op.name, ...(op.host === undefined ? {} : { host: op.host }) }];
    case 'revoke':
      return op.grants.map((grant) => grant.principal);
    case 'revokeRole':
      return [op.member];
    default:
      return [];
  }
}

export function checkOwnAccount(
  ops: readonly SecurityOperation[],
  current: PrincipalRef,
  security: SecurityCapabilities | undefined,
): void {
  const hosts = security?.hosts ?? false;
  for (const op of ops) {
    if (op.kind === 'setPassword' || !operationRisk(op, security).destructive) continue;
    if (targets(op).some((target) => sameAccount(target, current, hosts))) throw ownAccount();
  }
}

export function ownAccountWarnings(
  ops: readonly SecurityOperation[],
  current: PrincipalRef,
  security: SecurityCapabilities | undefined,
): string[] {
  const hosts = security?.hosts ?? false;
  return ops.some(
    (op) => op.kind === 'setPassword' && sameAccount(targets(op)[0] ?? { name: '' }, current, hosts),
  )
    ? ['The saved connection still uses the old password: update it in the connection’s settings.']
    : [];
}
