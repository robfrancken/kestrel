import {
  suiteError,
  type DeployLockedData,
  type DeployReason,
  type SuiteErrorException,
} from '@suite/contracts';

// Every refusal of a deploy.* method carries `data.reason` (DEPLOY_REASONS), so the UI words it from its locale and
// never parses a message. Messages name ids, environments and Servers, never output or secrets.

type RefusalCode = 'INVALID_INPUT' | 'NOT_FOUND' | 'DEPLOY_TARGET_INVALID';

export function refusal(
  code: RefusalCode,
  reason: DeployReason,
  message: string,
  hint?: string,
): SuiteErrorException {
  return suiteError(code, message, { data: { reason }, ...(hint === undefined ? {} : { hint }) });
}

/**
 * What to do about the lock. A deploy can break its own strategy's lock once it is abandoned (deploy.lock.break), but
 * never the other strategy's (ROB-168): the Lock check says which folder to remove by hand.
 */
const LOCK_HINTS = {
  own: 'Wait for that deploy to finish, or break the lock if it was abandoned.',
  other:
    'Wait for that deploy to finish. It uses the other strategy or an earlier version, so its lock can’t be broken here: if it was abandoned, remove the lock folder the Lock check names.',
} as const;

/**
 * DEPLOY_LOCKED: another deploy, from this machine or another, holds the server lock on `label`: this strategy's own
 * lock, or the other strategy's at the same path.
 */
export function lockedError(
  owner: Omit<DeployLockedData, 'reason'>,
  label: string,
  lock: keyof typeof LOCK_HINTS = 'own',
): SuiteErrorException {
  const data: DeployLockedData = {
    deployId: owner.deployId,
    by: owner.by,
    state: owner.state,
    since: owner.since,
    reason: 'locked',
  };
  return suiteError(
    'DEPLOY_LOCKED',
    `${owner.by} is deploying to ${label} (${owner.state} since ${owner.since})`,
    {
      hint: LOCK_HINTS[lock],
      data: { ...data },
    },
  );
}
