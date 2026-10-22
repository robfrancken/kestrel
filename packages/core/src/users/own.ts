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
// warning that the saved connection still has the old one, but not an empty one, which removes it. Where accounts
// have hosts, a missing host is `%`; where they have none, a host is ignored. Review of #232: a membership grant that
// takes an option away counts, and so do the settings that can stop the app's own sessions from working
// (read-only, another role, a short timeout); the other settings only warn.

const ownAccount = () =>
  suiteError('INVALID_INPUT', "These changes would lock this connection's own account out.", {
    hint: 'Use another account to change it.',
    data: { reason: 'ownAccount' },
  });

/** The accounts an operation acts on, for the check: grantees of a revoke, the member of a membership change. */
function targets(op: SecurityOperation): PrincipalRef[] {
  switch (op.kind) {
    case 'alterPrincipal':
    case 'dropPrincipal':
    case 'setPassword':
      return [{ name: op.name, ...(op.host === undefined ? {} : { host: op.host }) }];
    case 'setConfig':
      return [{ name: op.name }];
    case 'revoke':
      return op.grants.map((grant) => grant.principal);
    case 'grantRole':
    case 'revokeRole':
      return [op.member];
    default:
      return [];
  }
}

/** Settings that, on the own account, stop its sessions working at all. */
const LOCKING_SETTINGS = new Set(['default_transaction_read_only', 'role', 'session_authorization']);
/** Timeouts that, on the own account, stop its sessions working when short. */
const TIMEOUT_SETTINGS = new Set(['statement_timeout', 'idle_session_timeout']);
/** The shortest timeout the own account may get: catalog reads and applies need time. */
const TIMEOUT_FLOOR_MS = 5000;
const UNIT_MS: Record<string, number> = {
  us: 0.001,
  ms: 1,
  s: 1000,
  min: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** A timeout setting in milliseconds (no unit is ms), 0 for none; null when it isn't one. */
function timeoutMs(value: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*(us|ms|s|min|h|d)?\s*$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * (UNIT_MS[match[2] ?? 'ms'] ?? 1);
}

/** Whether a setting on the own account can lock the app out of it. */
function locksOut(op: Extract<SecurityOperation, { kind: 'setConfig' }>): boolean {
  if (op.value === null) return false;
  const parameter = op.parameter.toLowerCase();
  if (LOCKING_SETTINGS.has(parameter)) return true;
  if (!TIMEOUT_SETTINGS.has(parameter)) return false;
  const ms = timeoutMs(op.value);
  return ms === null || (ms > 0 && ms < TIMEOUT_FLOOR_MS);
}

export function checkOwnAccount(
  ops: readonly SecurityOperation[],
  current: PrincipalRef,
  security: SecurityCapabilities | undefined,
): void {
  const hosts = security?.hosts ?? false;
  for (const op of ops) {
    if (!targets(op).some((target) => sameAccount(target, current, hosts))) continue;
    const refused =
      op.kind === 'setPassword'
        ? op.password === ''
        : op.kind === 'setConfig'
          ? locksOut(op)
          : operationRisk(op, security).destructive;
    if (refused) throw ownAccount();
  }
}

export function ownAccountWarnings(
  ops: readonly SecurityOperation[],
  current: PrincipalRef,
  security: SecurityCapabilities | undefined,
): string[] {
  const hosts = security?.hosts ?? false;
  const own = (op: SecurityOperation): boolean =>
    targets(op).some((target) => sameAccount(target, current, hosts));
  const warnings: string[] = [];
  if (ops.some((op) => op.kind === 'setPassword' && own(op)))
    warnings.push(
      'The saved connection still uses the old password: update it in the connection’s settings.',
    );
  const settings = ops.flatMap((op) => (op.kind === 'setConfig' && own(op) ? [op.parameter] : []));
  if (settings.length > 0)
    warnings.push(
      `This changes the settings of the connection’s own account (${[...new Set(settings)].join(', ')}), from its next sign-in.`,
    );
  return warnings;
}
