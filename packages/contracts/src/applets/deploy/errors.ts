import { z } from 'zod';

import { DEPLOY_TARGET_PROBLEMS, DeployLockSchema, type DeployLock } from './targets';

// Review of #147: every refusal of a deploy.* method carries `data.reason`, one of DEPLOY_REASONS, so the UI words it
// from its locale and never parses a message.
//
// - DEPLOY_TARGET_INVALID: a DEPLOY_TARGET_PROBLEMS reason (the environment can't be deployed yet).
// - DEPLOY_LOCKED: 'locked', with the lock's owner (DeployLockedData).
// - INVALID_INPUT: 'notWaiting' (approve or refreshPlan on a run that isn't awaitingApproval), 'alreadyFinished'
//   (cancel a finished run), 'alreadyLive' (roll back to the live release), 'noReleases' (releases and rollbacks of
//   the script strategy), 'notLocked', 'lockOwnerMismatch' and 'lockNotBreakable' (deploy.lock.break), 'noProjectFile'
//   (deploy.recipe.save before projects.writeFile), 'cursorExpired' (deploy.runs.list).
// - NOT_FOUND: 'releaseMissing' (a rollback to a release the server no longer has).
// A plan hash that isn't the current plan's is PREVIEW_REQUIRED with PreviewRequiredData (`missing`, `expired` or
// `mismatch`), as every approval in the suite.

export const DEPLOY_REASONS = [
  ...DEPLOY_TARGET_PROBLEMS,
  'locked',
  'notWaiting',
  'alreadyFinished',
  'alreadyLive',
  'noReleases',
  'notLocked',
  'lockOwnerMismatch',
  'lockNotBreakable',
  'noProjectFile',
  'cursorExpired',
  'releaseMissing',
] as const;

export type DeployReason = (typeof DEPLOY_REASONS)[number];

/** `data` of a deploy.* refusal (INVALID_INPUT, NOT_FOUND, DEPLOY_TARGET_INVALID). */
export interface DeployRefusalData {
  reason: DeployReason;
}

/** `data` of DEPLOY_LOCKED: who holds the server lock (§3.8). */
export interface DeployLockedData extends Omit<DeployLock, 'breakable'> {
  reason: 'locked';
}

/** `data` of DEPLOY_TARGET_INVALID. */
export interface DeployTargetInvalidData {
  reason: (typeof DEPLOY_TARGET_PROBLEMS)[number];
}

export const DeployReasonSchema = z.enum(DEPLOY_REASONS);
export const DeployRefusalDataSchema = z.object({ reason: DeployReasonSchema });
export const DeployLockedDataSchema = DeployLockSchema.omit({ breakable: true }).extend({
  reason: z.literal('locked'),
});
export const DeployTargetInvalidDataSchema = z.object({ reason: z.enum(DEPLOY_TARGET_PROBLEMS) });
