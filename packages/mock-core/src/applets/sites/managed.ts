import {
  suiteError,
  type ManagedProgress,
  type ManagedRuntime,
  type ManagedRuntimeKind,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { later, phase3Of, runtimeKey, type InstalledRuntime } from './phase3-state';
import { sitesError } from './store';

// Managed runtimes in the mock (local sites Phase 3 plan §3.1): the pinned manifest for this OS and CPU, joined with
// what is installed. An install plays download, verify, extract and probe as sites.managed.progress, then lands.

/** The mock's manifest: PHP 8.4 and 8.5, Node 22 and 24, the native services' builds and cloudflared. */
export const MANAGED_MANIFEST: readonly InstalledRuntime[] = [
  {
    kind: 'php',
    version: '8.4.23',
    line: '8.4',
    size: 21_400_000,
    host: 'dl.static-php.dev',
    licence: 'PHP-3.01',
  },
  {
    kind: 'php',
    version: '8.5.8',
    line: '8.5',
    size: 22_100_000,
    host: 'dl.static-php.dev',
    licence: 'PHP-3.01',
  },
  { kind: 'node', version: '22.22.0', line: '22', size: 48_200_000, host: 'nodejs.org', licence: 'MIT' },
  { kind: 'node', version: '24.11.0', line: '24', size: 49_900_000, host: 'nodejs.org', licence: 'MIT' },
  {
    kind: 'postgres',
    version: '18.6.1',
    line: '18',
    size: 31_000_000,
    host: 'github.com',
    licence: 'PostgreSQL',
  },
  {
    kind: 'mysql',
    version: '8.4.7',
    line: '8.4',
    size: 214_000_000,
    host: 'cdn.mysql.com',
    licence: 'GPL-2.0-only',
  },
  { kind: 'mailpit', version: '1.32.0', line: '1', size: 13_800_000, host: 'github.com', licence: 'MIT' },
  { kind: 's3', version: '1.0.5', line: '1', size: 97_090_032, host: 'github.com', licence: 'Apache-2.0' },
  {
    kind: 'cloudflared',
    version: '2026.10.3',
    line: '2026',
    size: 39_500_000,
    host: 'github.com',
    licence: 'Apache-2.0',
  },
];

const versionParts = (version: string): number[] => version.split('.').map(Number);
const newer = (a: string, b: string): boolean => {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let n = 0; n < Math.max(x.length, y.length); n += 1)
    if ((x[n] ?? 0) !== (y[n] ?? 0)) return (x[n] ?? 0) > (y[n] ?? 0);
  return false;
};

/** An installed runtime of that kind (and line), the newest one. */
export function installedOf(mock: MockState, kind: string, line?: string): InstalledRuntime | null {
  let best: InstalledRuntime | null = null;
  for (const runtime of phase3Of(mock).installed.values())
    if (runtime.kind === kind && (line === undefined || runtime.line === line))
      if (best === null || newer(runtime.version, best.version)) best = runtime;
  return best;
}

/** Whether something running uses this runtime: a native service or a tunnel. */
function inUse(mock: MockState, runtime: InstalledRuntime): boolean {
  const store = phase3Of(mock);
  if (runtime.kind === 'cloudflared')
    return [...store.shares.values()].some((share) => share.kind === 'cloudflare');
  const running = [...store.native.entries()].filter(([, record]) => record.state !== 'stopped');
  return running.some(([id]) => id === `${runtime.kind}-${runtime.line}`);
}

export function listManaged(mock: MockState): ManagedRuntime[] {
  const store = phase3Of(mock);
  const installing = new Set([...store.installs.values()].map((i) => runtimeKey(i.kind, i.version)));
  const rows = new Map<string, InstalledRuntime>();
  for (const entry of [...MANAGED_MANIFEST, ...store.installed.values()])
    rows.set(runtimeKey(entry.kind, entry.version), entry);
  return [...rows.entries()].map(([key, entry]) => {
    const installed = store.installed.has(key);
    const update = installed
      ? (MANAGED_MANIFEST.filter(
          (other) =>
            other.kind === entry.kind &&
            other.line === entry.line &&
            newer(other.version, entry.version) &&
            !store.installed.has(runtimeKey(other.kind, other.version)),
        ).at(-1)?.version ?? null)
      : null;
    return {
      kind: entry.kind as ManagedRuntimeKind,
      version: entry.version,
      line: entry.line,
      size: entry.size,
      diskBytes: installed ? entry.size * 3 : null,
      state: installed ? 'installed' : installing.has(key) ? 'installing' : 'available',
      update,
      inUse: installed && inUse(mock, entry),
      host: entry.host,
      licence: entry.licence,
    };
  });
}

/** Starts an install of a manifest entry; its progress arrives as sites.managed.progress. */
export function installManaged(mock: MockState, kind: string, version: string): { installId: string } {
  const store = phase3Of(mock);
  const entry = MANAGED_MANIFEST.find((e) => e.kind === kind && e.version === version);
  if (!entry)
    throw sitesError(
      'INVALID_INPUT',
      `There is no ${kind} ${version} build for this computer`,
      'notAvailableHere',
    );
  const key = runtimeKey(kind, version);
  if (store.installed.has(key)) throw suiteError('INVALID_INPUT', `${kind} ${version} is installed already`);
  if ([...store.installs.values()].some((i) => runtimeKey(i.kind, i.version) === key))
    throw suiteError('INVALID_INPUT', `${kind} ${version} is being installed already`);
  store.seq += 1;
  const installId = `install-${store.seq}`;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  store.installs.set(installId, { kind, version, timers });
  const step = mock.scenario.stepMs;
  const progress = (patch: Pick<ManagedProgress, 'step' | 'state' | 'received'>) =>
    mock.events.broadcast('sites.managed.progress', {
      installId,
      kind: entry.kind as ManagedRuntimeKind,
      version,
      total: entry.size,
      problem: null,
      detail: null,
      ...patch,
    });
  [1, 2, 3, 4].forEach((quarter) =>
    later(timers, step * quarter, () =>
      progress({ step: 'download', state: 'running', received: Math.round((entry.size * quarter) / 4) }),
    ),
  );
  (['verify', 'extract', 'probe'] as const).forEach((name, n) =>
    later(timers, step * (5 + n), () => progress({ step: name, state: 'running', received: entry.size })),
  );
  later(timers, step * 8, () => {
    store.installs.delete(installId);
    store.installed.set(key, entry);
    progress({ step: 'probe', state: 'done', received: entry.size });
  });
  return { installId };
}

export function cancelManaged(mock: MockState, installId: string): void {
  const store = phase3Of(mock);
  const install = store.installs.get(installId);
  if (!install) throw suiteError('NOT_FOUND', `No install ${installId} is running`);
  for (const timer of install.timers) clearTimeout(timer);
  store.installs.delete(installId);
  mock.events.broadcast('sites.managed.progress', {
    installId,
    kind: install.kind as ManagedRuntimeKind,
    version: install.version,
    step: 'download',
    state: 'cancelled',
    received: 0,
    total: 0,
    problem: null,
    detail: null,
  });
}

export function removeManaged(mock: MockState, kind: string, version: string): void {
  const store = phase3Of(mock);
  const runtime = store.installed.get(runtimeKey(kind, version));
  if (!runtime) throw suiteError('NOT_FOUND', `${kind} ${version} isn't installed`);
  if (inUse(mock, runtime))
    throw sitesError(
      'INVALID_INPUT',
      `${kind} ${version} is in use`,
      'runtimeInUse',
      'Stop what uses it first.',
    );
  store.installed.delete(runtimeKey(kind, version));
}

/** The manifest's newest PHP or Node, not installed, whose line satisfies `accepts` (a rung's install action). */
export function installableFor(
  mock: MockState,
  kind: 'php' | 'node',
  accepts: (version: string) => boolean,
): InstalledRuntime | null {
  const store = phase3Of(mock);
  return (
    MANAGED_MANIFEST.filter(
      (entry) =>
        entry.kind === kind &&
        accepts(entry.version) &&
        !store.installed.has(runtimeKey(kind, entry.version)),
    ).at(-1) ?? null
  );
}
