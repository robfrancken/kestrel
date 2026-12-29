import {
  MANAGED_RUNTIME_KINDS,
  type ManagedProgress,
  type ManagedRuntime,
  type ManagedRuntimeKind,
  type NativeService,
  type Site,
} from '@suite/contracts';

import { nativeName, nativeUp } from './native';
import { shareActive } from './shares';
import { isActive } from './view';

// The runtimes panel's words and order (local sites Phase 3 plan §3.1): one row per manifest build or installed
// runtime, grouped by kind in the contract's order, newest first within a kind, and a download's progress in words.

type T = (key: string, params?: Record<string, unknown>) => string;

/** A runtime's identity: what progress events and the store key by. */
export const runtimeKey = (runtime: Pick<ManagedRuntime, 'kind' | 'version'>): string =>
  `${runtime.kind}@${runtime.version}`;

/** What the panel's test ids name a row by: `php-8.5.8`. */
export const runtimeRowId = (runtime: Pick<ManagedRuntime, 'kind' | 'version'>): string =>
  `${runtime.kind}-${runtime.version}`;

/** "PHP 8.5.8", "Node.js 24.11.0". */
export const runtimeName = (t: T, runtime: Pick<ManagedRuntime, 'kind' | 'version'>): string =>
  t('sites.runtimes.name', { kind: t(`sites.runtimes.kind.${runtime.kind}`), version: runtime.version });

/** A download's size in megabytes, as the manifest's hosts and installers give it: "22.1 MB". */
export const megabytes = (bytes: number, locale: string): string =>
  new Intl.NumberFormat(locale, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 }).format(
    bytes / 1_000_000,
  );

const parts = (version: string): number[] => version.split('.').map(Number);
const newerFirst = (a: string, b: string): number => {
  const [x, y] = [parts(a), parts(b)];
  for (let n = 0; n < Math.max(x.length, y.length); n += 1)
    if ((x[n] ?? 0) !== (y[n] ?? 0)) return (y[n] ?? 0) - (x[n] ?? 0);
  return 0;
};

/** The rows by kind, in the contract's order of kinds, each kind's newest version first; empty kinds left out. */
export function runtimeGroups(
  runtimes: readonly ManagedRuntime[],
): { kind: ManagedRuntimeKind; rows: ManagedRuntime[] }[] {
  return MANAGED_RUNTIME_KINDS.flatMap((kind) => {
    const rows = runtimes.filter((r) => r.kind === kind).sort((a, b) => newerFirst(a.version, b.version));
    return rows.length === 0 ? [] : [{ kind, rows }];
  });
}

/** Whether a running site runs on the managed runtime: its PHP or Node of that version, or a Cloudflare share's tunnel. */
function siteUses(site: Site, runtime: Pick<ManagedRuntime, 'kind' | 'version'>): boolean {
  if (!isActive(site.runtime.state)) return false;
  const managed = (used: { source: string; version: string } | null | undefined): boolean =>
    used?.source === 'managed' && used.version === runtime.version;
  if (runtime.kind === 'php') return managed(site.php.runtime);
  if (runtime.kind === 'node') return managed(site.node?.runtime);
  return runtime.kind === 'cloudflared' && shareActive(site.share) && site.share.kind === 'cloudflare';
}

/**
 * What uses an installed runtime, in words (hunt 7): "Used by shop and blog", the sites running on it, the native
 * service built from it, or the site a Cloudflare share runs for. A PHP in use that no running site uses runs code
 * ("Used by {applet.code}"). Null when it isn't in use, or nothing here says by what.
 */
export function runtimeUse(
  t: T,
  runtime: ManagedRuntime,
  sites: readonly Site[],
  services: readonly NativeService[],
  locale: string,
): string | null {
  if (!runtime.inUse) return null;
  const names = [
    ...sites.filter((site) => siteUses(site, runtime)).map((site) => site.name),
    ...services
      .filter(
        (each) => each.kind === runtime.kind && each.version === runtime.version && nativeUp(each.state),
      )
      .map((each) => nativeName(t, each)),
  ];
  if (names.length > 0)
    return t('sites.runtimes.usedBy', {
      names: new Intl.ListFormat(locale, { type: 'conjunction' }).format(names),
    });
  return runtime.kind === 'php' ? t('sites.runtimes.usedByCode') : null;
}

/** How far an install is, 0–100: the download is most of it; checking, unpacking and trying it out the rest. */
export function installPercent(event: Pick<ManagedProgress, 'step' | 'received' | 'total'>): number {
  if (event.step !== 'download') return event.step === 'verify' ? 92 : event.step === 'extract' ? 96 : 99;
  return event.total === 0 ? 0 : Math.min(90, Math.round((event.received / event.total) * 90));
}

/** Why an install failed, in words: "The download stopped. Check the connection, then try again." */
export const failureText = (t: T, event: Pick<ManagedProgress, 'problem' | 'detail'>): string =>
  t(`sites.runtimes.problem.${event.problem ?? 'network'}`, { detail: event.detail ?? '' });

/** "Downloading 50%", "Checking the download", "Unpacking", "Trying it out". */
export function installText(t: T, event: Pick<ManagedProgress, 'step' | 'received' | 'total'>): string {
  if (event.step !== 'download') return t(`sites.runtimes.step.${event.step}`);
  const percent = event.total === 0 ? 0 : Math.round((event.received / event.total) * 100);
  return t('sites.runtimes.step.download', { percent });
}
