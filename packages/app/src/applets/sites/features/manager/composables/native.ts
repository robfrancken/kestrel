import type {
  ManagedRuntime,
  NativeService,
  NativeServiceKind,
  NativeServiceState,
  SiteServiceNative,
} from '@suite/contracts';

import type { Handoff } from './handoffs';
import { runtimeGroups } from './runtimes';
import type { Tone } from './view';

// The native services panel's rules (local sites Phase 3 plan §3.3) as plain functions: each state's tone and the one
// action a row offers, the manifest build Install downloads, the loopback URL Open in database hands to quick
// connect, and Mailpit's and RustFS's own UIs. Instances have no password (Q10), so no URL carries one; S3 storage's
// key stays in the core (B8).

type T = (key: string, params?: Record<string, unknown>) => string;

export const nativeUp = (state: NativeServiceState): boolean => state === 'running' || state === 'starting';

export function nativeTone(state: NativeServiceState): Tone {
  if (state === 'running') return 'success';
  if (state === 'starting' || state === 'stopping') return 'warning';
  return state === 'crashed' ? 'danger' : 'neutral';
}

/** The row's main action: Install its runtime, Start or Stop; none without a build here, or while it stops. */
export function nativeAction(
  service: Pick<NativeService, 'available' | 'state'>,
): 'install' | 'start' | 'stop' | null {
  if (!service.available || service.state === 'stopping') return null;
  if (service.state === 'notInstalled') return 'install';
  return nativeUp(service.state) ? 'stop' : 'start';
}

/** "PostgreSQL 18", "MySQL 8.4". */
export const nativeName = (t: T, service: Pick<NativeService, 'kind' | 'line'>): string =>
  t('sites.native.name', { kind: t(`sites.runtimes.kind.${service.kind}`), line: service.line });

/** A site's instance names its line only in its id, `<kind>-<line>`. */
export const siteNativeName = (t: T, service: Pick<SiteServiceNative, 'id' | 'kind'>): string =>
  nativeName(t, { kind: service.kind, line: service.id.slice(service.kind.length + 1) });

/** The newest manifest build of the instance's kind and line: what Install downloads. */
export const buildOf = (
  runtimes: readonly ManagedRuntime[],
  service: Pick<NativeService, 'kind' | 'line'>,
): ManagedRuntime | null =>
  runtimeGroups(runtimes)
    .find((group) => group.kind === service.kind)
    ?.rows.find((runtime) => runtime.line === service.line) ?? null;

const DATABASE_USERS: Partial<Record<NativeServiceKind, { scheme: string; user: string }>> = {
  postgres: { scheme: 'postgres', user: 'postgres' },
  mysql: { scheme: 'mysql', user: 'root' },
  mariadb: { scheme: 'mysql', user: 'root' },
};

/** Open in database, while a database instance runs: quick connect's form with its loopback URL, to confirm there. */
export function nativeDatabaseHandoff(
  service: Pick<NativeService, 'kind' | 'state' | 'port'>,
): Handoff | null {
  const database = DATABASE_USERS[service.kind];
  if (database === undefined || service.state !== 'running' || service.port === null) return null;
  return {
    command: 'connections.quickConnect',
    args: { url: `${database.scheme}://${database.user}@127.0.0.1:${service.port}` },
  };
}

/** Where each kind's own web UI lives on its UI port: Mailpit's mail, RustFS's console (B8). */
const UI_PATHS: Partial<Record<NativeServiceKind, string>> = { mailpit: '/', s3: '/rustfs/console/' };

const uiUrl = (
  service: Pick<NativeService, 'kind' | 'state' | 'uiPort'>,
  kind: NativeServiceKind,
): string | null =>
  service.kind === kind && service.state === 'running' && service.uiPort !== null
    ? `http://127.0.0.1:${service.uiPort}${UI_PATHS[kind] ?? '/'}`
    : null;

/** Mailpit's own UI on loopback, while it runs. */
export const mailUrl = (service: Pick<NativeService, 'kind' | 'state' | 'uiPort'>): string | null =>
  uiUrl(service, 'mailpit');

/** RustFS's console on loopback, while an S3 instance runs (B8): it signs in with this computer's pair. */
export const consoleUrl = (service: Pick<NativeService, 'kind' | 'state' | 'uiPort'>): string | null =>
  uiUrl(service, 's3');
