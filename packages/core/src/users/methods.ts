import { suiteError, type DriverFeature, type PrincipalRef } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';

import { declares, onMeta } from '#core/activity/methods';
import { explainDeps, type ExplainDeps } from '#core/explain/plan';
import type { ConnectionRuntime } from '#core/runtime/connection-runtime';
import type { CoreServices } from '#core/services';

// What the users handlers share (WP 5.11 plan §2.3–§2.7): their deps, the driver's optional reads (UNSUPPORTED without
// their feature), and the account the connection signs in as.

export type UsersDeps = ExplainDeps & Pick<CoreServices, 'events'>;

export function usersDeps(services: CoreServices): UsersDeps {
  return { ...explainDeps(services), events: services.events };
}

export const noUsers = (runtime: ConnectionRuntime) =>
  suiteError('UNSUPPORTED', `${runtime.descriptor.info.displayName} has no users or roles to manage.`);

/** The feature each optional member is declared under. */
const FEATURES = {
  principals: 'principals',
  currentAccount: 'principals',
  privileges: 'privileges',
} as const satisfies Record<string, DriverFeature>;

/** The driver's optional read `name`, bound to its descriptor; UNSUPPORTED unless the driver has it and declares it. */
export function usersMethod<K extends keyof typeof FEATURES>(
  runtime: ConnectionRuntime,
  name: K,
): NonNullable<DriverDescriptor[K]> {
  const method = runtime.descriptor[name];
  if (!method || !declares(runtime, FEATURES[name])) throw noUsers(runtime);
  return method.bind(runtime.descriptor) as NonNullable<DriverDescriptor[K]>;
}

/** UNSUPPORTED unless the connection's driver writes security DDL. */
export function requireSecurityDdl(runtime: ConnectionRuntime): void {
  if (!runtime.dialect().security || !declares(runtime, 'securityDdl')) throw noUsers(runtime);
}

/** The account the connection signs in as, and what limits its view of the others, as an app read on meta. */
export function readCurrentAccount(
  deps: UsersDeps,
  runtime: ConnectionRuntime,
  signal: AbortSignal,
): Promise<{ principal: PrincipalRef; limitedBy: string | null }> {
  const current = usersMethod(runtime, 'currentAccount');
  return onMeta(deps, runtime, signal, (driver, opts) => current(driver, opts));
}

/**
 * Whether an account is `ref`: by name and, where accounts have hosts, host (case-insensitively, a missing one `%`).
 * Where they have none, a host is ignored, as the dialect ignores it: it can't make the own account another one
 * (review of #232).
 */
export const sameAccount = (
  account: { name: string; host?: string | null | undefined },
  ref: PrincipalRef,
  hosts = false,
): boolean => {
  if (!hosts) return account.name === ref.name;
  const host = (value: string | null | undefined): string => (value ?? '%').toLowerCase();
  return account.name === ref.name && host(account.host) === host(ref.host);
};
