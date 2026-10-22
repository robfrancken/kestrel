import { PRINCIPALS_MAX, type DbPrincipal, type DbPrincipalList } from '@suite/contracts';

import { onMeta } from '#core/activity/methods';
import { sameAccount, usersMethod, type UsersDeps } from './methods';

// users.list (WP 5.11 plan §2.3): the driver's accounts and the one the connection signs in as, read in one app slot
// of the meta session; that account marked `current`; users first, then by name and host; capped at PRINCIPALS_MAX.

const byKindNameHost = (a: DbPrincipal, b: DbPrincipal): number =>
  (a.kind === b.kind ? 0 : a.kind === 'user' ? -1 : 1) ||
  (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
  ((a.host ?? '') < (b.host ?? '') ? -1 : (a.host ?? '') > (b.host ?? '') ? 1 : 0);

export async function listPrincipals(
  deps: UsersDeps,
  params: { connectionId: string },
  signal: AbortSignal,
): Promise<DbPrincipalList> {
  const runtime = deps.connections.ready(params.connectionId);
  const principals = usersMethod(runtime, 'principals');
  const current = usersMethod(runtime, 'currentAccount');
  const { listed, account } = await onMeta(deps, runtime, signal, async (driver, opts) => ({
    listed: await principals(driver, opts),
    account: await current(driver, opts),
  }));
  const hosts = runtime.capabilities?.security?.hosts ?? false;
  const marked = listed
    .map((principal) =>
      sameAccount(principal, account.principal, hosts) ? { ...principal, current: true } : principal,
    )
    .sort(byKindNameHost);
  return {
    items: marked.slice(0, PRINCIPALS_MAX),
    truncated: marked.length > PRINCIPALS_MAX,
    limitedBy: account.limitedBy,
  };
}
