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

/** DEPLOY_LOCKED: another deploy, from this machine or another, holds the server lock on `label`. */
export function lockedError(owner: Omit<DeployLockedData, 'reason'>, label: string): SuiteErrorException {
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
      hint: 'Wait for that deploy to finish, or break the lock if it was abandoned.',
      data: { ...data },
    },
  );
}
