import { brand } from '@suite/brand';
import { formatDeepLink, type Server, type SuiteNotification } from '@suite/contracts';

import { PROJECT_IDS } from '#mock-core/fixtures/projects';
import type { Scenario } from '#mock-core/fixtures/scenarios';
import type { MockState } from '#mock-core/runtime/state';
import { ensureCycle, firstCheck, openAlerts, readMachine } from './activity';
import { MACHINE_HOSTS, machineAt } from './machines';
import { seedScans } from './scanning';
import { gapsOf } from './series';
import { monitorStore, type Watched } from './store';

// The monitor scenarios (monitor applet design §6, and its design boards): `world`, three watched servers as the
// boards show them; `empty`, the same Servers saved but none watched; `firstCheck`, web-1 just watched, its first check
// under way; `signIn`, the world with web-1 waiting for the user to sign in (a key whose passphrase isn't in the
// agent).

export type MonitorScenario = NonNullable<Scenario['monitor']>;

export const MONITOR_SERVER_IDS = {
  web1: '0191f0a0-0000-7000-8000-00000000c301',
  db1: '0191f0a0-0000-7000-8000-00000000c302',
  staging1: '0191f0a0-0000-7000-8000-00000000c303',
  /** web-1 again, as root: a second record of the same machine (sameMachineAs, setLogin). */
  web1Root: '0191f0a0-0000-7000-8000-00000000c304',
} as const;

const server = (
  id: string,
  name: string,
  host: string,
  environment: Server['environment'],
  patch: Partial<Server> = {},
): Server => ({
  id,
  name,
  host,
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment,
  color: null,
  secretPolicy: 'store',
  ...patch,
});

const SERVERS: readonly Server[] = [
  server(MONITOR_SERVER_IDS.web1, 'web-1', MACHINE_HOSTS.web1, 'production'),
  // db-1 has no public address: it is reached through web-1.
  server(MONITOR_SERVER_IDS.db1, 'db-1', MACHINE_HOSTS.db1, 'production', {
    jumpHosts: [
      { alias: null, host: MACHINE_HOSTS.web1, port: 22, user: 'deploy', auth: 'agent', keyFile: null },
    ],
  }),
  server(MONITOR_SERVER_IDS.staging1, 'staging-1', MACHINE_HOSTS.staging1, 'staging'),
];
const WEB_1_ROOT = server(MONITOR_SERVER_IDS.web1Root, 'web-1 (root)', MACHINE_HOSTS.web1, 'production', {
  user: 'root',
});

/** How long ago each server's last background check ran, in seconds, as the boards say. */
const CHECKED_SECONDS_AGO: Readonly<Record<string, number>> = {
  [MONITOR_SERVER_IDS.web1]: 20,
  [MONITOR_SERVER_IDS.db1]: 40,
  [MONITOR_SERVER_IDS.staging1]: 15,
};

export function seedMonitor(mock: MockState, scenario: MonitorScenario): void {
  for (const saved of scenario === 'world' || scenario === 'signIn' ? [...SERVERS, WEB_1_ROOT] : SERVERS)
    if (!mock.savedServers.has(saved.id)) mock.savedServers.set(saved.id, structuredClone(saved));
  linkToShop(mock);
  const store = monitorStore(mock);
  const now = mock.now().getTime();
  if (scenario === 'firstCheck') {
    const watched = newWatched(SERVERS[0]!, now);
    store.watched.set(watched.serverId, watched);
    firstCheck(mock, watched, 3000);
    return;
  }
  if (scenario === 'empty') return;
  for (const saved of SERVERS) {
    const { id } = saved;
    const watched = newWatched(saved, now);
    watched.dataSince = now - watched.machine.watchedDaysAgo * 86_400_000;
    watched.gaps = gapsOf(watched.machine, now);
    watched.read = readMachine(mock, watched, now);
    watched.lastCheckedAt = new Date(now - CHECKED_SECONDS_AGO[id]! * 1000).toISOString();
    store.watched.set(id, watched);
    openAlerts(mock, watched, watched.machine.alerts, now, false);
    seedScans(mock, { kind: 'server', watched }, now);
  }
  if (scenario === 'signIn') {
    const web1 = store.watched.get(MONITOR_SERVER_IDS.web1)!;
    web1.status = 'needsSignIn';
    web1.lastError = 'SSH_AUTH_FAILED';
    web1.lastCheckedAt = new Date(now - 2 * 3_600_000).toISOString();
  }
  seedNotifications(mock, now);
  ensureCycle(mock);
}

/** A saved Server just watched, through its own login: nothing read yet, and no health before `since`. */
export function newWatched(saved: Server, since: number): Watched {
  return {
    serverId: saved.id,
    loginServerId: saved.id,
    machine: machineAt(saved.host),
    status: null,
    lastCheckedAt: null,
    lastError: null,
    mutedUntil: null,
    dataSince: since,
    gaps: [],
    read: null,
    rulesOff: new Set(),
    pins: new Map(),
    addedSources: [],
  };
}

/** web-1 and db-1 serve shop's production, staging-1 its staging; only where the `projects` fixtures put shop. */
function linkToShop(mock: MockState): void {
  if (!mock.projectRecords.has(PROJECT_IDS.shop)) return;
  const links = [
    [MONITOR_SERVER_IDS.web1, 'production'],
    [MONITOR_SERVER_IDS.db1, 'production'],
    [MONITOR_SERVER_IDS.staging1, 'staging'],
  ] as const;
  for (const [targetId, environmentKey] of links)
    if (!mock.projectLinks.some((link) => link.kind === 'server' && link.targetId === targetId))
      mock.projectLinks.push({
        projectId: PROJECT_IDS.shop,
        environmentKey,
        applet: 'shared',
        kind: 'server',
        targetId,
      });
}

/** The two notifications the boards show: web-1's reboot reminder and staging-1's queue. */
function seedNotifications(mock: MockState, now: number): void {
  const store = monitorStore(mock);
  const alertOf = (serverId: string, ruleId: string) =>
    [...store.alerts.values()].find((alert) => alert.serverId === serverId && alert.ruleId === ruleId);
  const reboot = alertOf(MONITOR_SERVER_IDS.web1, 'kernel');
  const queue = alertOf(MONITOR_SERVER_IDS.staging1, 'serviceDown');
  const seeded: SuiteNotification[] = [];
  const shop = mock.projectRecords.has(PROJECT_IDS.shop);
  const add = (
    id: string,
    minutesAgo: number,
    fields: Pick<SuiteNotification, 'level' | 'title' | 'body' | 'environmentKey'>,
    alertId: string | undefined,
  ) => {
    if (alertId === undefined || mock.notifications.some((n) => n.id === id)) return;
    seeded.push({
      id,
      applet: 'monitor',
      at: new Date(now - minutesAgo * 60_000).toISOString(),
      read: false,
      link: formatDeepLink({ commandId: 'monitor.openAlert', payload: { alertId } }, brand.executableName),
      ...fields,
      projectId: shop ? PROJECT_IDS.shop : null,
      environmentKey: shop ? fields.environmentKey : null,
    });
  };
  add(
    'ntf_monitor_reboot',
    3,
    {
      level: 'info',
      title: 'web-1 · Reboot needed for kernel 6.8.0-49',
      body: 'A reminder: 6.8.0-49-generic is installed and waits for a reboot.',
      environmentKey: 'production',
    },
    reboot?.alertId,
  );
  add(
    'ntf_monitor_queue',
    8,
    {
      level: 'error',
      title: 'staging-1 · shop-queue is down',
      body: 'Supervisor stopped shop-queue after 3 restarts.',
      environmentKey: 'staging',
    },
    queue?.alertId,
  );
  mock.notifications = [...seeded, ...mock.notifications];
}
