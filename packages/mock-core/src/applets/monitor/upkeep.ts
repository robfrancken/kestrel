import { brand } from '@suite/brand';
import {
  MONITOR_UNIT_PATTERN,
  MONITOR_WATCHER_UNITS_MAX,
  PREVIEW_TTL_MS,
  type ApprovalContext,
  type MonitorChangeDetail,
  type MonitorChangePlan,
  type MonitorReboot,
  type MonitorWatcher,
  type MonitorWatcherConfig,
  type MonitorWebhookFormat,
  type RiskClass,
  type Server,
  type ServerChangeWarning,
  type ServerOperation,
  type UpdatesSelection,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { sha256Hex } from '#mock-core/runtime/hash';
import { registerPreview, requireApproval, rungFor, stalePreview } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { serverChanged } from './activity';
import { iso } from './series';
import { later, monitorStore, nextId, type Watched } from './store';
import { accessOf, refused, watchedOf } from './views';

// Phase 3 in the monitor mock (monitor applet design §4.9–§4.10, WP 16.17 for WPs 16.19 and 16.20): plans of updates,
// a reboot, restarts and the watcher, shaped as {applet.deploy}'s engine will plan them, approved on their rung and
// "run" here (the real engine's jobs are WP 16.18's). Updates install what was planned and leave the pending list;
// a reboot plays its states a few hundred milliseconds apart; the watcher's channels keep whether each is set, the
// webhook's host and its format, never an address.

/** How long each reboot state lasts in the mock. */
export const REBOOT_STEP_MS = 150;

interface StoredPlan {
  plan: MonitorChangePlan;
  riskClass: RiskClass;
  serverName: string;
  /** What applying it does here. */
  run: () => void;
}

interface WatcherState {
  config: MonitorWatcherConfig | null;
  lastRunAt: number | null;
  webhook: { host: string; format: MonitorWebhookFormat } | null;
  email: boolean;
}

interface UpkeepStore {
  plans: Map<string, StoredPlan>;
  reboots: Map<string, MonitorReboot>;
  watchers: Map<string, WatcherState>;
}

const upkeepStores = new WeakMap<MockState, UpkeepStore>();
const upkeepOf = (mock: MockState): UpkeepStore => {
  let store = upkeepStores.get(mock);
  if (!store) {
    store = { plans: new Map(), reboots: new Map(), watchers: new Map() };
    upkeepStores.set(mock, store);
  }
  return store;
};

/** The monitor login is on web-1 (its `monitorAccess` change set ran), and only web-1 has sendmail. */
const WATCHER_READY = new Set(['web-1']);

function watcherOf(mock: MockState, serverId: string): WatcherState {
  const store = upkeepOf(mock);
  let state = store.watchers.get(serverId);
  if (!state) {
    state = { config: null, lastRunAt: null, webhook: null, email: false };
    store.watchers.set(serverId, state);
  }
  return state;
}

/** The engine changes a server through root or passwordless sudo: the watched record, else another of the machine. */
function changeLogin(mock: MockState, watched: Watched, server: Server): Server {
  const records = [
    server,
    ...[...mock.savedServers.values()].filter((s) => s.id !== server.id && s.host === server.host),
  ];
  const able = records.find((record) => {
    const privilege = accessOf(watched.machine, record).privilege;
    return privilege === 'root' || privilege === 'sudo';
  });
  if (!able)
    return refused(
      'sudoRequired',
      `${server.name} needs a login with root or passwordless sudo: ${brand.name} never asks for a sudo password`,
    );
  return able;
}

/** The Server's Project environment when one is linked, else its own tag: team floors apply. */
function contextOf(mock: MockState, server: Server): ApprovalContext {
  const link = mock.projectLinks.find(
    (l) => l.applet === 'shared' && l.kind === 'server' && l.targetId === server.id,
  );
  return link
    ? { projectId: link.projectId, environmentKey: link.environmentKey }
    : { tag: server.environment, name: server.name };
}

async function makePlan(
  mock: MockState,
  server: Server,
  input: {
    riskClass: RiskClass;
    operations: ServerOperation[];
    warnings: ServerChangeWarning[];
    detail: MonitorChangeDetail;
    serverReaches: string[];
    run: () => void;
  },
): Promise<MonitorChangePlan> {
  const context = contextOf(mock, server);
  const createdAt = mock.now().toISOString();
  const planId = nextId(monitorStore(mock), 'plan');
  const hash = await sha256Hex(
    JSON.stringify([server.id, input.detail, input.operations, input.riskClass, createdAt]),
  );
  const plan: MonitorChangePlan = {
    planId,
    serverId: server.id,
    hash,
    operations: input.operations,
    warnings: input.warnings,
    rung: rungFor(mock, context, input.riskClass),
    context,
    serverReaches: input.serverReaches,
    detail: input.detail,
    createdAt,
    expiresAt: new Date(Date.parse(createdAt) + PREVIEW_TTL_MS).toISOString(),
  };
  upkeepOf(mock).plans.set(planId, {
    plan,
    riskClass: input.riskClass,
    serverName: server.name,
    run: input.run,
  });
  registerPreview(mock, {
    applet: 'monitor',
    riskClass: input.riskClass,
    target: server.name,
    payloadHash: hash,
    summary: `${input.detail.area} · ${server.name}`,
  });
  return structuredClone(plan);
}

/** An apply: the plan the user saw, on its rung, then "the job". Each plan applies once. */
export async function applyPlan(
  mock: MockState,
  params: { planId: string; hash: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ jobId: string }> {
  const { plans } = upkeepOf(mock);
  const stored = plans.get(params.planId);
  if (!stored) throw stalePreview('provision', params.planId, 'missing');
  const { plan, riskClass, serverName } = stored;
  if (params.hash !== plan.hash) throw stalePreview(riskClass, serverName, 'mismatch');
  if (mock.now().getTime() > Date.parse(plan.expiresAt)) {
    plans.delete(params.planId);
    throw stalePreview(riskClass, serverName, 'expired');
  }
  await requireApproval(
    mock,
    {
      applet: 'monitor',
      riskClass,
      target: serverName,
      context: plan.context,
      previewHash: plan.hash,
      summary: `${plan.detail.area} · ${serverName}`,
    },
    origin,
    signal,
  );
  if (!plans.delete(params.planId)) throw stalePreview(riskClass, serverName, 'missing');
  stored.run();
  return { jobId: nextId(monitorStore(mock), 'job') };
}

const command = (argv: string[], why: 'install' | 'restart' | 'other'): ServerOperation => ({
  kind: 'command',
  argv,
  sudo: true,
  why,
});

// ── Updates (MON-32) ────────────────────────────────────────────────────────────────────────────────────────────────

export function planUpdates(
  mock: MockState,
  serverId: string,
  packages: UpdatesSelection,
): Promise<MonitorChangePlan> {
  const { watched, server } = watchedOf(mock, serverId);
  const pending = watched.read?.updates.pending ?? [];
  if (watched.machine.os.id !== 'ubuntu' && watched.machine.os.id !== 'debian')
    refused(
      'noApt',
      `${server.name} isn't a Debian or Ubuntu server: its updates are applied with its own tools`,
    );
  changeLogin(mock, watched, server);
  const chosen =
    packages === 'all'
      ? pending
      : packages === 'security'
        ? pending.filter((update) => update.security)
        : pending.filter((update) => packages.includes(update.name));
  if (chosen.length === 0 || (Array.isArray(packages) && chosen.length !== packages.length))
    refused('noUpdates', `Nothing pending on ${server.name} matches`);
  const pins = chosen.map((update) => `${update.name}=${update.to}`);
  const reboot = chosen.some((update) => /^(?:linux-|libc6)/.test(update.name));
  return makePlan(mock, server, {
    riskClass: 'provision',
    operations: [
      command(['apt-get', 'update'], 'other'),
      command(
        ['apt-get', 'install', '--only-upgrade', '-y', '-o', 'Dpkg::Options::=--force-confold', ...pins],
        'install',
      ),
    ],
    warnings: reboot ? ['packagesStay', 'rebootAfter'] : ['packagesStay'],
    detail: {
      area: 'updates',
      packages: chosen.map((update) => ({
        name: update.name,
        from: update.from,
        to: update.to,
        security: update.security,
      })),
      refreshedAt: mock.now().toISOString(),
    },
    serverReaches: ['archive.ubuntu.com', 'security.ubuntu.com'],
    run: () => {
      if (!watched.read) return;
      const installed = new Set(chosen.map((update) => update.name));
      watched.read.updates.pending = watched.read.updates.pending.filter(
        (update) => !installed.has(update.name),
      );
      serverChanged(mock, serverId);
    },
  });
}

// ── A reboot (MON-33) ───────────────────────────────────────────────────────────────────────────────────────────────

function rebootChanged(mock: MockState, reboot: MonitorReboot, state: MonitorReboot['state']): void {
  reboot.state = state;
  reboot.changedAt = mock.now().toISOString();
  mock.events.broadcast('monitor.reboot.changed', { reboot: structuredClone(reboot) });
}

/** Plays a reboot through its states: down, back with the kernel it should boot, checked. */
function playReboot(mock: MockState, watched: Watched, reboot: MonitorReboot): void {
  const store = monitorStore(mock);
  const steps: MonitorReboot['state'][] = ['goingDown', 'returning', 'verifying', 'done'];
  const step = (i: number): void =>
    later(store, REBOOT_STEP_MS, () => {
      if (reboot.state === 'cancelled') return;
      const state = steps[i]!;
      if (state === 'done' && watched.read) {
        reboot.kernel = reboot.expectedKernel;
        watched.read.updates.kernel.running = reboot.expectedKernel ?? watched.read.updates.kernel.running;
        watched.read.updates.kernel.rebootRequired = false;
        watched.read.bootedAt = mock.now().getTime();
        serverChanged(mock, watched.serverId);
      }
      rebootChanged(mock, reboot, state);
      if (i + 1 < steps.length) step(i + 1);
    });
  step(0);
}

export function planReboot(mock: MockState, serverId: string): Promise<MonitorChangePlan> {
  const { watched, server } = watchedOf(mock, serverId);
  changeLogin(mock, watched, server);
  const links = mock.projectLinks.filter(
    (l) => l.applet === 'shared' && l.kind === 'server' && l.targetId === serverId,
  );
  const siblings = [
    ...new Map(
      mock.projectLinks
        .filter(
          (l) =>
            l.applet === 'shared' &&
            l.kind === 'server' &&
            l.targetId !== serverId &&
            links.some((own) => own.projectId === l.projectId && own.environmentKey === l.environmentKey),
        )
        .flatMap((l) => {
          const other = mock.savedServers.get(l.targetId);
          return other ? [[other.id, { serverId: other.id, name: other.name }] as const] : [];
        }),
    ).values(),
  ];
  const kernel = watched.read?.updates.kernel.newestInstalled ?? watched.read?.updates.kernel.running ?? null;
  return makePlan(mock, server, {
    riskClass: 'provision',
    operations: [command(['shutdown', '-r', '+1', `Rebooted from ${brand.name}`], 'other')],
    warnings: siblings.length > 0 ? ['rebootOneAtATime'] : [],
    detail: {
      area: 'reboot',
      stops: (watched.read?.services ?? []).filter((s) => s.state === 'running').map((s) => s.name),
      environments: links.map((l) => ({ projectId: l.projectId, environmentKey: l.environmentKey })),
      siblings,
      kernel,
    },
    serverReaches: [],
    run: () => {
      const now = mock.now().getTime();
      const reboot: MonitorReboot = {
        serverId,
        jobId: null,
        state: 'scheduled',
        at: iso(now + 60_000),
        expectedKernel: kernel,
        kernel: null,
        servicesDown: [],
        changedAt: iso(now),
      };
      upkeepOf(mock).reboots.set(serverId, reboot);
      rebootChanged(mock, reboot, 'scheduled');
      playReboot(mock, watched, reboot);
    },
  });
}

export function cancelReboot(mock: MockState, serverId: string): void {
  const { server } = watchedOf(mock, serverId);
  const reboot = upkeepOf(mock).reboots.get(serverId);
  if (!reboot || reboot.state !== 'scheduled')
    refused('noRebootScheduled', `No reboot of ${server.name} is waiting to start`);
  rebootChanged(mock, reboot, 'cancelled');
}

export function rebootOf(mock: MockState, serverId: string): MonitorReboot | null {
  watchedOf(mock, serverId);
  const reboot = upkeepOf(mock).reboots.get(serverId);
  return reboot ? structuredClone(reboot) : null;
}

// ── Restarts (MON-34) ───────────────────────────────────────────────────────────────────────────────────────────────

export function planRestart(mock: MockState, serverId: string, units: string[]): Promise<MonitorChangePlan> {
  const { watched, server } = watchedOf(mock, serverId);
  changeLogin(mock, watched, server);
  const listed = new Set(watched.read?.updates.needsRestart.services ?? []);
  const unknown = units.find((unit) => !listed.has(unit.replace(/\.service$/, '')));
  if (unknown !== undefined)
    refused('unitNotRestartable', `${unknown} isn't a service needrestart lists on ${server.name}`);
  return makePlan(mock, server, {
    riskClass: 'execute',
    operations: units.map((unit) => command(['systemctl', 'restart', unit], 'restart')),
    warnings: [],
    detail: { area: 'restart', units },
    serverReaches: [],
    run: () => {
      if (!watched.read) return;
      const restarted = new Set(units.map((unit) => unit.replace(/\.service$/, '')));
      watched.read.updates.needsRestart.services = watched.read.updates.needsRestart.services.filter(
        (name) => !restarted.has(name),
      );
      serverChanged(mock, serverId);
    },
  });
}

// ── The watcher (MON-35–MON-37) ─────────────────────────────────────────────────────────────────────────────────────

const exe = brand.executableName;
const WATCHER_FILES = [
  { path: `/usr/local/lib/${exe}/monitor-watch.sh`, mode: '0755' },
  { path: `/etc/${exe}/monitor-watch.conf`, mode: '0644' },
  { path: `/etc/systemd/system/${exe}-monitor-watch.service`, mode: '0644' },
  { path: `/etc/systemd/system/${exe}-monitor-watch.timer`, mode: '0644' },
];

/** A watcher's file as the change set writes or removes it: the config is the only one whose text says anything. */
function watcherFile(
  path: string,
  mode: string,
  before: string | null,
  after: string | null,
): ServerOperation {
  const lines = (text: string | null, sign: string) =>
    text === null ? [] : text.split('\n').map((line) => `${sign}${line}`);
  return {
    kind: 'file',
    path,
    owner: 'root',
    group: 'root',
    mode,
    before,
    beforeHash: null,
    after,
    diff: [`--- ${path}`, `+++ ${path}`, ...lines(before, '-'), ...lines(after, '+')].join('\n'),
    drift: before === null ? null : 'none',
  };
}

function configText(config: MonitorWatcherConfig): string {
  return `# ${brand.name} monitor watcher. Managed: change it from ${brand.name}.\n${JSON.stringify(config, null, 2)}`;
}

function textOf(path: string, config: MonitorWatcherConfig | null): string | null {
  if (config === null) return null;
  if (path.endsWith('.conf')) return configText(config);
  if (path.endsWith('.timer'))
    return '[Timer]\nOnBootSec=5min\nOnUnitActiveSec=5min\nRandomizedDelaySec=30s\nPersistent=true';
  if (path.endsWith('.service'))
    return `[Service]\nType=oneshot\nUser=${exe}-monitor\nLoadCredential=channels:/etc/${exe}/monitor-channels.conf\nProtectSystem=strict\nProtectHome=yes\nPrivateTmp=yes\nNoNewPrivileges=yes\nStateDirectory=${exe}-monitor\nNice=10\nExecStart=/usr/local/lib/${exe}/monitor-watch.sh`;
  return '#!/bin/sh\n# The checks: /proc, df, the watched units, reboot-required, error lines, certificates.';
}

export function watcherView(mock: MockState, serverId: string): MonitorWatcher {
  const { watched } = watchedOf(mock, serverId);
  const state = watcherOf(mock, serverId);
  const ready = WATCHER_READY.has(watched.machine.key);
  return {
    installed: state.config !== null,
    drift: state.config === null ? null : 'none',
    config: structuredClone(state.config),
    lastRunAt: state.lastRunAt === null ? null : iso(state.lastRunAt),
    channels: {
      webhook: {
        set: state.webhook !== null,
        host: state.webhook?.host ?? null,
        format: state.webhook?.format ?? null,
      },
      email: { set: state.email },
    },
    sendmail: watched.read === null ? null : ready,
    access: ready,
  };
}

export function planWatcher(
  mock: MockState,
  serverId: string,
  channels: { webhook: boolean; email: boolean } | null,
): Promise<MonitorChangePlan> {
  const { watched, server } = watchedOf(mock, serverId);
  const state = watcherOf(mock, serverId);
  if (!WATCHER_READY.has(watched.machine.key))
    refused('watcherNeedsAccess', `The watcher runs as the monitor login: give ${server.name} one first`);
  changeLogin(mock, watched, server);
  if (channels?.webhook && state.webhook === null) refused('channelMissing', 'Set the webhook first');
  if (channels?.email && !state.email) refused('channelMissing', 'Set the e-mail address first');
  const config: MonitorWatcherConfig | null =
    channels === null
      ? null
      : {
          rules: structuredClone(mock.settings['monitor.rules']),
          units: (watched.read?.services ?? [])
            .filter((s) => s.watched && MONITOR_UNIT_PATTERN.test(s.id))
            .map((s) => s.id)
            .slice(0, MONITOR_WATCHER_UNITS_MAX),
          sources: [],
          channels: {
            webhook: channels.webhook ? (state.webhook?.format ?? 'json') : null,
            email: channels.email,
          },
          perHour: mock.settings['monitor.notifications.perServerPerHour'],
        };
  const action = config === null ? 'remove' : state.config === null ? 'install' : 'apply';
  // `apply` rewrites the config alone; removing a watcher that isn't there changes nothing.
  const files =
    action === 'apply'
      ? WATCHER_FILES.filter((f) => f.path.endsWith('.conf'))
      : action === 'remove' && state.config === null
        ? []
        : WATCHER_FILES;
  return makePlan(mock, server, {
    riskClass: 'provision',
    operations: files.map((file) =>
      watcherFile(file.path, file.mode, textOf(file.path, state.config), textOf(file.path, config)),
    ),
    warnings: [],
    detail: { area: 'monitorWatcher', action },
    serverReaches: config?.channels.webhook && state.webhook ? [state.webhook.host] : [],
    run: () => {
      state.config = config;
      state.lastRunAt = config === null ? null : mock.now().getTime();
    },
  });
}

/** Write-only: the host and format are kept, never the URL. */
export function setWebhook(
  mock: MockState,
  serverId: string,
  url: string,
  format: MonitorWebhookFormat,
): void {
  watchedOf(mock, serverId);
  watcherOf(mock, serverId).webhook = { host: new URL(url).hostname, format };
}

export function setEmail(mock: MockState, serverId: string): void {
  watchedOf(mock, serverId);
  watcherOf(mock, serverId).email = true;
}

export function clearChannel(mock: MockState, serverId: string, channel: 'webhook' | 'email'): void {
  watchedOf(mock, serverId);
  const state = watcherOf(mock, serverId);
  if (channel === 'webhook') state.webhook = null;
  else state.email = false;
}
