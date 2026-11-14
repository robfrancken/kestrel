import { z } from 'zod';

import { DEPLOY_TARGET_PROBLEMS, DeployLockSchema, type DeployLock } from './targets';

// Review of #147: every refusal of a deploy.* method carries `data.reason`, one of DEPLOY_REASONS, so the UI words it
// from its locale and never parses a message.
//
// - DEPLOY_TARGET_INVALID: a DEPLOY_TARGET_PROBLEMS reason (the environment can't be deployed yet).
// - DEPLOY_LOCKED: 'locked', with the lock's owner (DeployLockedData).
// - INVALID_INPUT: 'notWaiting' (approve or refreshPlan on a run that isn't awaitingApproval; deploy.provision.resume
//   on a provisioning run that isn't detached), 'alreadyFinished'
//   (cancel a finished run), 'alreadyLive' (roll back to the live release), 'noReleases' (releases and rollbacks of
//   the script strategy), 'notLocked', 'lockOwnerMismatch' and 'lockNotBreakable' (deploy.lock.break), 'noProjectFile'
//   (deploy.recipe.save before projects.writeFile), 'cursorExpired' (deploy.runs.list).
// - NOT_FOUND: 'releaseMissing' (a rollback to a release the server no longer has).
// A plan hash that isn't the current plan's is PREVIEW_REQUIRED with PreviewRequiredData (`missing`, `expired` or
// `mismatch`), as every approval in the suite.
//
// Deploy Phase 2 plan §5.3 and §5.6:
// - INVALID_INPUT: 'overrideReasonRequired' (an unmet `required` gate, WP 15.8), 'unsupportedEnvValue' (naming the key,
//   never the value), 'repoKeyExists', 'hostKeyChanged' (the git host's key changed between scan and trust),
//   'noRepositoryHost' (a repository on the Server itself needs no key).
// - NOT_FOUND: 'envMissing' (no .env file to compare or edit), 'notLinked' (a Server that isn't linked to the
//   environment the request names).
// - Deploy Phase 3 plan §3.1–§3.5: provisioning's refusals join DEPLOY_SERVER_REASONS (its check's failed
//   preconditions, the profile's values the Server can't take, and a job's `sshdOverridden` or `sshReverted`).
// - The Server page's refusals (DEPLOY_SERVER_REASONS), as INVALID_INPUT: 'firewallLockout' carries the address and
//   port it would lock out (DeployFirewallLockoutData), 'unsafeValue' the field (DeployUnsafeValueData), never the
//   value. A change set's stale or expired hash is PREVIEW_REQUIRED, as a plan's.
//
// Deploy Phase 4 plan §5 (2.36.0):
// - INVALID_INPUT: 'notCurrent' (smoke checks for a deploy whose release isn't live), 'noSmokeChecks' (a recipe with
//   none), 'followLimit' (a window following DEPLOY_LOG_FOLLOWS_MAX logs already), 'sourceUnavailable' (reading a log
//   source that isn't available; the source says why).
// - The Server page's: a backup without socket or peer authentication, or of a database the engine doesn't have; a
//   heartbeat installed before its URL was set; push-to-deploy behind a jump host, a workflow before the key, and a
//   workflow file {brand} didn't write.

/** Why a Server page method refuses (deploy Phase 2 plan §5.6). */
export const DEPLOY_SERVER_REASONS = [
  'sudoRequired', // neither root nor passwordless sudo: {brand} never asks for a sudo password
  'unsupportedOs',
  'notLinked',
  'noSite', // TLS or a site removal for an environment without a `site`
  'notManaged', // Keep live on a file without a managed header
  'firewallLockout',
  'firewallReverted', // no fresh connection reached the Server, so the timed revert restored the rules
  'phpInUse', // a managed pool still uses that version
  'appUserRoot', // the deploy path belongs to root: the app, workers and cron never run as root
  'serverLocked', // another change set holds the Server's lock
  'changedSincePlan', // a file changed on the Server since the change set was made: nothing was written
  'unsafeValue',
  'toolMissing', // nginx, PHP-FPM, Supervisor, certbot or ufw isn't installed
  // Deploy Phase 3 plan §3.1–§3.5 (2.31.0): provisioning.
  'noSystemd',
  'noApt',
  'keyLoginRequired', // the Server record logs in with a password, which hardening turns off
  'rootLoginInUse', // `rootLogin: 'no'` while the provisioning login is root
  'noAuthorizedKeys',
  'deployUserReserved',
  'deployUserSystem', // an existing user below uid 1000
  'swapUnsupported', // a filesystem that can't hold a swap file (btrfs)
  'timezoneUnknown',
  'phpUnavailable', // the PPA has no build of that PHP for this release
  'provisionRunning', // this machine already provisions that Server
  'sshdOverridden', // sshd's effective settings aren't the ones written (a Match block, an earlier file): restored
  'sshReverted', // no fresh session reached the Server after an sshd change, so the timed revert restored it
  'revertFailed', // a revert couldn't restore every file: the Server needs a look
  'provisionOnly', // deploy.changes.plan with a `provision` step: only deploy.provision.plan plans those (review of #315)
  // Deploy Phase 4 plan §3.4–§3.6 (2.36.0): backup and heartbeat timers, and push-to-deploy.
  'backupNeedsSocketAuth', // the engine's admin login needs a password: {brand} never puts one in a timer
  'backupDatabaseMissing',
  'heartbeatUrlMissing', // install before deploy.heartbeats.setUrl
  'ciNeedsDirectSsh', // the Server is behind a jump host, which the CI's ssh can't take
  'ciNotInstalled', // a workflow file before the key and script are on the Server
  'workflowForeign', // a file {brand} didn't write is at the workflow's path: it is never overwritten
  // Monitor applet design §4.8 (2.60.0): the monitor login.
  'monitorUserExists', // a user named <exe>-monitor is there, and the monitorAccess area didn't make it
  // Monitor applet design §4.9–§4.10 (2.61.0): upkeep and the watcher.
  'noUpdates', // nothing pending matches the selection
  'updatesWouldRemove', // the simulation removes a package (a `Remv` line): never planned
  'unitNotRestartable', // a unit the server doesn't list as a service, or one needrestart doesn't name
  'noRebootScheduled', // a cancel with no reboot of {brand}'s waiting
  'watcherNeedsAccess', // the watcher runs as the monitor login: install monitorAccess first
  'channelMissing', // a channel is on without its address: set it first (monitor.channels.*)
  'sendmailMissing', // e-mail is on and the Server has no /usr/sbin/sendmail
  // 2.67.0 (WP 15.28): restores, and SQLite backups.
  'restoreNewerDumps', // the backup has a newer dump than the one chosen, and the user didn't say to restore it anyway
  'restoreNeedsLaravel', // the environment's live release has no artisan: its maintenance mode can't be turned on
  'backupDumpMissing', // the dump isn't on the Server (any more)
  'backupFileMissing', // the SQLite file isn't there, isn't a plain file, or is root's
  'restoreDiskLow', // the backups folder's disk can't hold the dump a restore takes first
] as const;

export type DeployServerReason = (typeof DEPLOY_SERVER_REASONS)[number];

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
  'overrideReasonRequired',
  'envMissing',
  'unsupportedEnvValue',
  'repoKeyExists',
  'hostKeyChanged',
  'noRepositoryHost',
  'notCurrent',
  'noSmokeChecks',
  'followLimit',
  'sourceUnavailable',
  ...DEPLOY_SERVER_REASONS,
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

/** `data` of a firewall rule set that wouldn't keep this machine's SSH session reachable (§3.5). */
export interface DeployFirewallLockoutData {
  reason: 'firewallLockout';
  address: string; // the client address the Server sees: this machine, or the last jump host
  port: number; // the port sshd answered on
}

/** `data` of a value a server-side file can't hold: the field's path, never the value (§4.2). */
export interface DeployUnsafeValueData {
  reason: 'unsafeValue';
  field: string;
}

export const DeployReasonSchema = z.enum(DEPLOY_REASONS);
export const DeployRefusalDataSchema = z.object({ reason: DeployReasonSchema });
export const DeployLockedDataSchema = DeployLockSchema.omit({ breakable: true }).extend({
  reason: z.literal('locked'),
});
export const DeployTargetInvalidDataSchema = z.object({ reason: z.enum(DEPLOY_TARGET_PROBLEMS) });
export const DeployFirewallLockoutDataSchema = z.object({
  reason: z.literal('firewallLockout'),
  address: z.string(),
  port: z.number().int().min(1).max(65_535),
});
export const DeployUnsafeValueDataSchema = z.object({ reason: z.literal('unsafeValue'), field: z.string() });
