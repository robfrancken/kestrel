import { createHash } from 'node:crypto';

import { suiteError, type MonitorLogKind, type ServerDraft } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { LogPipeline, ParsedEntry } from '#core/logs';
import { MONITOR_WATCH_FILES } from '#core/servers/monitor-watch';
import { nginxServers } from '../remote/discover';
import type { HardeningRead } from '../remote/hardening';
import type {
  AccessRead,
  CycleRead,
  DiscoveryRead,
  HealthRead,
  InventoryRead,
  MonitorRemote,
  SiteCheck,
  UpdatesRead,
  WatcherRead,
} from '../seams';

// Fakes of the §7 seams for the service's tests: a remote whose reads the test sets, and a pipeline that reads one
// entry per line, `ERROR` lines at level 4, and fingerprints by the line's words.

export const draft = (name: string, host = `${name}.example.com`): ServerDraft => ({
  name,
  host,
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
});

export const access = (overrides: Partial<AccessRead> = {}): AccessRead => ({
  login: 'deploy',
  privilege: 'none',
  groups: { adm: true, systemdJournal: true },
  gaps: [],
  helper: null,
  appUser: false,
  family: 'apt',
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  tools: { journalctl: true, docker: false, supervisorctl: false, needrestart: true },
  ...overrides,
});

export const health = (overrides: Partial<HealthRead> = {}): HealthRead => ({
  serverTime: Date.now(),
  offsetMinutes: 0,
  uptimeSeconds: 1000,
  kernel: '6.8.0-48-generic',
  cores: 2,
  memoryBytes: 4_000_000_000,
  memAvailableBytes: 2_000_000_000,
  swapTotalBytes: 0,
  swapFreeBytes: 0,
  load1: 0.4,
  procs: 120,
  pressure: { cpu: null, memory: null, io: null },
  disks: [{ mount: '/', type: 'ext4', sizeBytes: 100, usedBytes: 40, inodesPct: 3 }],
  cpu: { busy: 100, iowait: 1, steal: 0, total: 1000 },
  net: [],
  io: null,
  topProcesses: [{ name: 'php-fpm8.3', cpuPct: 3, memPct: 4 }],
  virtualization: 'kvm',
  timeSynced: true,
  ...overrides,
});

export const discovery = (overrides: Partial<DiscoveryRead> = {}): DiscoveryRead => ({
  sources: [
    {
      id: 'laravel',
      kind: 'laravel',
      origin: 'file',
      label: 'shop laravel.log',
      locator: '/var/www/shop/storage/logs/laravel.log',
      root: false,
      available: true,
      reason: null,
      maskedBy: 'env',
      appRoot: '/var/www/shop/current',
    },
  ],
  knownUnits: ['nginx.service'],
  releases: [],
  sites: [],
  ...overrides,
});

export const updates = (overrides: Partial<UpdatesRead> = {}): UpdatesRead => ({
  family: 'apt',
  listsUpdatedAt: null,
  pending: [],
  held: [],
  removals: 0,
  kernel: {
    running: '6.8.0-48-generic',
    newestInstalled: '6.8.0-48-generic',
    pending: null,
    rebootRequired: false,
    rebootPackages: [],
    livepatch: null,
  },
  needsRestart: { checked: true, services: [] },
  unattended: { installed: true, enabled: true, lastRunAt: null, lastOutcome: null },
  copyCommand: null,
  ...overrides,
});

export interface FakeRemote extends MonitorRemote {
  next: {
    access: AccessRead;
    cycle: Omit<CycleRead, 'health'> & { health?: HealthRead };
    updates: UpdatesRead;
    discovery: DiscoveryRead;
    inventory: InventoryRead;
    watcher: WatcherRead;
  };
  calls: string[];
  /** The `since` of each watcher read: not in `calls`, which the checks' order tests compare. */
  watcherSince: number[];
  /** The site checks each cycle asked (server observability). */
  siteChecks: SiteCheck[][];
}

/** No watcher on the Server. */
export const noWatcher = (): WatcherRead => ({
  user: false,
  sendmail: false,
  sendmailPrivileged: false,
  files: MONITOR_WATCH_FILES.map((path) => ({ path, state: 'absent' as const })),
  config: null,
  lastRunAt: null,
  alerts: [],
  samples: [],
});

export function fakeRemote(): FakeRemote {
  const remote: FakeRemote = {
    next: {
      access: access(),
      cycle: { services: [], chunks: [] },
      updates: updates(),
      discovery: discovery(),
      inventory: { os: null, apps: [] },
      watcher: noWatcher(),
    },
    calls: [],
    watcherSince: [],
    siteChecks: [],
    watcher: (_session, since) => {
      remote.watcherSince.push(since);
      return Promise.resolve(remote.next.watcher);
    },
    access: () => {
      remote.calls.push('access');
      return Promise.resolve(remote.next.access);
    },
    discover: () => {
      remote.calls.push('discovery');
      return Promise.resolve(remote.next.discovery);
    },
    updates: () => {
      remote.calls.push('updates');
      return Promise.resolve(remote.next.updates);
    },
    inventory: () => {
      remote.calls.push('inventory');
      return Promise.resolve(remote.next.inventory);
    },
    cycle: (input) => {
      remote.calls.push('cycle');
      remote.siteChecks.push([...(input.sites ?? [])]);
      const { chunks, services, unavailable, health: read, sites } = remote.next.cycle;
      // Each chunk is read once.
      remote.next.cycle = { ...remote.next.cycle, chunks: [] };
      return Promise.resolve({
        chunks,
        services,
        health: read ?? health(),
        ...(unavailable ? { unavailable } : {}),
        ...(sites ? { sites } : {}),
      });
    },
  };
  return remote;
}

export const fakePipeline: LogPipeline = {
  parse: (_kind: MonitorLogKind, text: string) => ({
    entries: text
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line): ParsedEntry => ({
        at: new Date().toISOString(),
        approx: true,
        level: line.startsWith('ERROR') ? 4 : 1,
        message: line,
        detail: null,
        unit: null,
      })),
    carry: null,
  }),
  redact: (entry) => ({ ...entry, message: entry.message.replace(/secret=\S+/, 'secret=[redacted]') }),
  fingerprint: (entry) =>
    entry.level >= 4
      ? {
          key: createHash('sha256').update(entry.message.replace(/\d+/g, '<n>')).digest('hex').slice(0, 32),
          title: entry.message.replace(/\d+/g, '<n>'),
          culprit: null,
          release: null,
        }
      : null,
};

export function fakeSession(): SshSession & { closed: boolean } {
  const session = {
    closed: false,
    exec: () => Promise.reject(suiteError('INTERNAL', 'The fake session runs nothing')),
    spawn: () => {
      throw suiteError('INTERNAL', 'The fake session runs nothing');
    },
    close: () => {
      session.closed = true;
      return Promise.resolve();
    },
  };
  return session;
}

/**
 * A hardening read through a login without root: MySQL listening to everyone, no ufw, and one certificate nginx
 * serves, which expires on 2027-02-01.
 */
export const hardeningRead = (): HardeningRead => ({
  audit: {
    sshd: null,
    unattendedUpgrades: true,
    sudoUsers: [],
    ports: [{ protocol: 'tcp', address: '0.0.0.0', port: 3306, process: null, public: true }],
    rebootRequired: false,
    fail2ban: true,
    securityUpdates: null,
    foreignRules: null,
  },
  facts: {
    ufw: false,
    ntp: true,
    php: [],
    nginx: new Map(),
    servers: nginxServers(
      'server { listen 443 ssl; server_name shop.example.com; ssl_certificate /etc/ssl/shop.pem; }',
    ),
    timers: [],
  },
  firewall: null,
  plan: { envs: [], roots: [], certificates: [{ path: '/etc/ssl/shop.pem', root: true }] },
  apps: {
    envs: new Map(),
    git: new Map(),
    certificates: new Map([['/etc/ssl/shop.pem', ['notAfter=Feb  1 12:00:00 2027 GMT', 'issuer=CN=R11']]]),
  },
});
