import { suiteError, toSuiteError, type DeployReason, type SuiteError } from '@suite/contracts';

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
  // Backup timers (deploy Phase 4 plan §3.4).
  'backupNeedsSocketAuth',
  'backupDatabaseMissing',
]);

export function refusalText(error: SuiteError, i18n: FeatureContext['i18n']): string {
  const data = error.data ?? {};
  const reason = data['reason'];
  if (typeof reason !== 'string' || !WORDED.has(reason as DeployReason))
    return error.hint ? `${error.message} ${error.hint}` : error.message;
  const text = (value: unknown): string =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return i18n.t(`deploy.server.reason.${reason}`, {
    address: text(data['address']),
    port: text(data['port']),
    field: text(data['field']),
  });
}

/**
 * A core call whose failure becomes an error toast titled `title` (an i18n key); a declined prompt says nothing.
 * `handle` sees the failure first and returns true when it dealt with it. Resolves undefined after any failure.
 */
export async function attempt<T>(
  title: string,
  call: () => Promise<T>,
  handle: (error: SuiteError) => boolean = () => false,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (caught) {
    const error = toSuiteError(caught);
    if (error.code === 'PROMPT_CANCELLED' || error.code === 'CANCELLED' || handle(error)) return undefined;
    const { toasts, i18n } = servers();
    toasts.show({ kind: 'error', title: i18n.t(title), description: refusalText(error, i18n) });
    return undefined;
  }
}
