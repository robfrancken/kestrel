import {
  suiteError,
  toSuiteError,
  type DeployReason,
  type ServerArea,
  type SuiteError,
} from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import type { FeatureContext } from '#app/shell/types';

// The servers feature's context, kept by its setup for the stores, which run outside components; and how a refused
// Server page call reads. Every refusal carries `data.reason`, so it is worded from this feature's locale, with the
// address and port of a firewall lockout and the field of an unsafe value (never the value), and never parsed from
// the core's message.

let held: FeatureContext | null = null;

export function attachServers(ctx: FeatureContext): () => void {
  held = ctx;
  return () => {
    if (held === ctx) held = null;
  };
}

export function servers(): FeatureContext {
  if (held === null) throw suiteError('INTERNAL', 'The servers feature is not set up');
  return held;
}

/** Reasons this feature words itself; any other falls back to the core's message and hint. */
const WORDED: ReadonlySet<DeployReason> = new Set<DeployReason>([
  'sudoRequired',
  'unsupportedOs',
  'notLinked',
  'noSite',
  'notManaged',
  'firewallLockout',
  'firewallReverted',
  'phpInUse',
  'appUserRoot',
  'serverLocked',
  'changedSincePlan',
  'unsafeValue',
  'toolMissing',
  'recipeNotApproved',
  'noSettings',
  'alreadyFinished',
  // Provisioning's plan and Provision (deploy Phase 3 plan §3.3).
  'noSystemd',
  'noApt',
  'keyLoginRequired',
  'rootLoginInUse',
  'noAuthorizedKeys',
  'deployUserReserved',
  'deployUserSystem',
  'swapUnsupported',
  'timezoneUnknown',
  'phpUnavailable',
  'provisionRunning',
  // A provisioning run's module job, and Continue (deploy Phase 3 plan §3.3, §3.5).
  'sshdOverridden',
  'sshReverted',
  'revertFailed',
  'notWaiting',
  // Backup timers (deploy Phase 4 plan §3.4), and restores (WP 15.28).
  'backupNeedsSocketAuth',
  'backupDatabaseMissing',
  'restoreNewerDumps',
  'restoreNeedsLaravel',
  'backupDumpMissing',
]);

/**
 * A backup's refusals whose cause only the core can name (review of #410), in its message and hint: which folder is a
 * link, not root's or writable by others, or which unit {brand} didn't write, and whether an engine is missing or only
 * stopped. A general wording would hide a sign of tampering, or give the wrong fix.
 */
const CORE_WORDED: ReadonlyMap<ServerArea, ReadonlySet<DeployReason>> = new Map([
  // WP 15.28: why a SQLite file can't be copied (missing, not a plain file, root's), and how much room a restore needs.
  ['backup', new Set<DeployReason>(['notManaged', 'toolMissing', 'backupFileMissing', 'restoreDiskLow'])],
  // A link or a folder not root's where a heartbeat's file goes, or a backup's unit it can't ping after.
  ['heartbeat', new Set<DeployReason>(['notManaged'])],
]);

/** Worded here, then the core's hint: the engine's own fix (and that a password in /root/.my.cnf doesn't count). */
const WITH_HINT: ReadonlySet<DeployReason> = new Set<DeployReason>(['backupNeedsSocketAuth']);

/** How a refusal reads; `area` is the change set's, when a plan was refused. */
export function refusalText(error: SuiteError, i18n: FeatureContext['i18n'], area?: ServerArea): string {
  const data = error.data ?? {};
  const reason = data['reason'] as DeployReason;
  const core = errorText(error, i18n);
  if (
    typeof reason !== 'string' ||
    !WORDED.has(reason) ||
    (area !== undefined && CORE_WORDED.get(area)?.has(reason) === true)
  )
    return core;
  const text = (value: unknown): string =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  const worded = i18n.t(`deploy.server.reason.${reason}`, {
    address: text(data['address']),
    port: text(data['port']),
    field: text(data['field']),
  });
  return WITH_HINT.has(reason) && error.hint ? `${worded} ${error.hint}` : worded;
}

/**
 * A core call whose failure becomes an error toast titled `title` (an i18n key); a declined prompt says nothing.
 * `handle` sees the failure first and returns true when it dealt with it; `area` is a planned change set's, for its
 * wording (refusalText). Resolves undefined after any failure.
 */
export async function attempt<T>(
  title: string,
  call: () => Promise<T>,
  handle: (error: SuiteError) => boolean = () => false,
  area?: ServerArea,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (caught) {
    const error = toSuiteError(caught);
    if (error.code === 'PROMPT_CANCELLED' || error.code === 'CANCELLED' || handle(error)) return undefined;
    const { toasts, i18n } = servers();
    toasts.show({ kind: 'error', title: i18n.t(title), reason: refusalText(error, i18n, area) });
    return undefined;
  }
}
