import {
  MONITOR_SAMPLE_VALUES_MAX,
  isSameMachine,
  isSuiteError,
  suiteError,
  type MonitoredServer,
  type MonitorLogEntry,
  type MonitorReboot,
  type MonitorScan,
  type MonitorScanTarget,
  type ProjectLinkRef,
  type Server,
  type SuiteErrorCode,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import type { SshSession } from '@suite/ssh';

import type { EolFeed, EolRead } from '#core/eol';
import { createThrottle, type Throttle } from '#core/jobs/throttle';
import type { LogPipeline } from '#core/logs';
import type { NotificationInput } from '#core/notifications/service';
import type { ServerChangeProvider } from '#core/servers/changes';
import { readBoot, type BootRead } from '#core/servers/reboot';
import type { ServerApp } from '#core/servers/server-apps';
import type { EventBus, Logger } from '#core/services';
import type { AppStore, MonitorAlertRecord, MonitorServerPrefs } from '#core/store/types';
import { createAlerts, type AlertNotice, type Alerts } from './alerts';
import { runChecks, type CheckDeps, type ServerRuntime } from './checks';
import type { PrivateRules } from './inventory/private';
import { evaluateRules, type RuleFacts } from './rules';
import { createScanRunner } from './scans';
import { createScheduler, type CheckKind, type CheckOutcome, type Scheduler } from './scheduler';
import type { MonitorRemote, WatcherAlert } from './seams';
import { openMonitorStore, removeMonitorServerDir, sweepMonitorServerDirs, type ScansStore } from './store';
import { createUpkeep, type Upkeep } from './upkeep';
import type { VulnsService } from './vulns/service';
import type { VulnsStore } from './vulns/store';
import { serverView, type RuntimeStatus } from './views';

// Monitor applet design §4.1–§4.3 and §4.11: the monitor service, one per core. It keeps a runtime for each watched
// Server (its monitor.db, its session, what the last checks found), runs the scheduler's checks over one long-lived
// session per Server (at most monitor.maxSessions stay open), feeds the rules and alerts, and sends the events. Checks
// nobody started run under a window-less origin, so they never prompt: one that would marks the Server needsSignIn,
// a changed host key hostKeyChanged, and both stop background checks until a window acts. A scan (Phase 2, WP 16.10)
// runs as one of a Server's checks, over its session, and never prompts; a Project's runs in the core on its own.
// Updates, a reboot and restarts (Phase 3, WP 16.19) go through {applet.deploy}'s engine (upkeep.ts): while a reboot
// is under way the Server's checks wait, and once it has ended the rules see how it went and every check runs again.

const SIGN_IN: ReadonlySet<string> = new Set([
  'PROMPT_CANCELLED',
  'SECRET_UNAVAILABLE',
  'SSH_HOST_KEY_UNKNOWN',
  'SSH_AUTH_FAILED',
]);
const ERRORS_EVENT_MS = 5000;
const SERVER_EVENT_MS = 1000;
const ROLLUP_MS = 5 * 60_000;
const SWEEP_MS = 3_600_000;
const SWEEP_BATCH = 1000;
const ALERTS_KEEP_MS = 90 * 86_400_000;

export interface MonitorDeps {
  store: AppStore;
  events: EventBus;
  logger: Pick<Logger, 'warn' | 'info'>;
  dataDir: string;
  /** servers.open for the monitor applet, through the login record. */
  openSession: (serverId: string, origin: OriginPort, signal: AbortSignal) => Promise<SshSession>;
  notify: (input: NotificationInput) => void;
  /** A deep link to a hand-off, or null. */
  link: (commandId: string, payload: unknown) => string | null;
  parts: () => { remote: MonitorRemote; pipeline: LogPipeline };
  /** End of life (WP 16.12): the Server's versions, read with its updates, and endoflife.date's data behind its opt-in. */
  eol: { read: (session: SshSession, signal: AbortSignal) => Promise<EolRead>; feed: EolFeed };
  /** Hardening and certificates (WP 16.13), and the ports the Server's linked Projects expect to be public. */
  readHardening: CheckDeps['readHardening'];
  expectedPorts: (serverId: string) => Promise<number[]>;
  apps: (serverId: string) => Promise<ServerApp[]>;
  /** The site checks the Server's linked Projects set (server observability, WP 16.22). */
  siteChecks: CheckDeps['siteChecks'];
  /** A local Project's folder; NOT_FOUND for an unknown Project. */
  projectRoot: (projectId: string) => string;
  /** The project file's private-package rules for a scan of the target (§4.6 step 2). */
  privateRules: (target: MonitorScanTarget) => Promise<PrivateRules>;
  /** Vulnerability data (WP 16.11): a scan's matching step, and the inventory's counts of open findings. */
  vulns: Pick<VulnsService, 'matchInventory' | 'findingsByPackage'>;
  now: () => number;
  random: () => number;
  yieldTo: () => Promise<void>;
  /** The origin of checks nobody started: it has no window, so a prompt is refused at once. */
  background: OriginPort;
  /** {applet.deploy}'s engine, through the core's server-changes seam (WP 16.19). */
  changes: () => ServerChangeProvider;
  /** Resolves after `ms`; rejects once `signal` aborts. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

interface Watched extends ServerRuntime {
  session: SshSession | null;
  status: RuntimeStatus;
  unreachableChecks: number;
  hostKeyChanged: boolean;
  /** The window that last showed or asked to check the Server: a check it started may prompt there. */
  askedBy: OriginPort | null;
  /** The next check opens a new session (Check now: access read afresh). */
  reconnect: boolean;
  /** The scan asked for or running, until it ends. */
  scan: MonitorScan | null;
  serverEvents: Throttle<null>;
  errorEvents: Throttle<null>;
}

export interface MonitorInternals {
  deps: MonitorDeps;
  scheduler: Scheduler;
  alerts: Alerts;
  upkeep: Upkeep;
  watched: Map<string, Watched>;
  /** Windows that show each Server (focus) and follow its logs (live). */
  focus: Map<string, Map<string, OriginPort>>;
  live: Map<string, Map<string, OriginPort>>;
  server(serverId: string): Server;
  runtime(serverId: string): Watched;
  view(serverId: string): MonitoredServer;
  prefs(serverId: string): MonitorServerPrefs;
  setPrefs(serverId: string, change: (prefs: MonitorServerPrefs) => MonitorServerPrefs): void;
  watch(serverId: string, origin: OriginPort): void;
  unwatch(serverId: string, deleteData: boolean): void;
  deleteData(serverId: string): void;
  ask(serverId: string, origin: OriginPort, kinds?: readonly CheckKind[]): void;
  setFocus(serverId: string, origin: OriginPort, on: boolean): void;
  setLive(serverId: string, origin: OriginPort, on: boolean): void;
  releaseOrigin(origin: OriginPort): void;
  alertView(alert: MonitorAlertRecord): ReturnType<Alerts['view']>;
  linksOf(serverId: string): ProjectLinkRef[];
  /** Starts a scan of the target, or joins the one running; its id. NOT_FOUND for an unknown target. */
  scan(target: MonitorScanTarget, trigger: MonitorScan['trigger']): string;
  /** The target's scans: NOT_FOUND for a Server not watched or an unknown Project; null for one never scanned. */
  scans(target: MonitorScanTarget): (ScansStore & VulnsStore) | null;
  /** One read a window asked for, over the watched Server's session: NOT_FOUND for a Server not watched. */
  read<T>(
    serverId: string,
    origin: OriginPort,
    run: (session: SshSession) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>;
  close(): void;
}

const codeOf = (error: unknown): SuiteErrorCode => (isSuiteError(error) ? error.code : 'INTERNAL');

/**
 * rebootFailed's fact: the Server's last reboot once it ended. One that didn't come back counts as back once a check
 * has reached the Server (`reached`); a cancelled one says nothing.
 */
function rebootFact(reboot: MonitorReboot | null, reached: boolean): Pick<RuleFacts, 'reboot'> {
  const state = reboot?.state;
  if (reboot === null || (state !== 'done' && state !== 'notBack' && state !== 'checkFailed')) return {};
  const { expectedKernel, kernel, servicesDown } = reboot;
  return {
    reboot: { state: reached && state === 'notBack' ? 'done' : state, expectedKernel, kernel, servicesDown },
  };
}

export function createMonitorService(deps: MonitorDeps): MonitorInternals {
  const { store } = deps;
  const watched = new Map<string, Watched>();
  const focus = new Map<string, Map<string, OriginPort>>();
  const live = new Map<string, Map<string, OriginPort>>();

  const server = (serverId: string): Server => {
    const found = store.servers.get(serverId);
    if (!found) throw suiteError('NOT_FOUND', `No Server ${serverId}`);
    return found;
  };
  const runtime = (serverId: string): Watched => {
    const found = watched.get(serverId);
    if (!found) throw suiteError('NOT_FOUND', `Server ${serverId} isn't watched`);
    return found;
  };
  const row = (serverId: string) => {
    const found = store.monitorServers.get(serverId);
    if (!found?.watching) throw suiteError('NOT_FOUND', `Server ${serverId} isn't watched`);
    return found;
  };
  const isMuted = (serverId: string): boolean => {
    const until = store.monitorServers.get(serverId)?.mutedUntil ?? null;
    return until === 'forever' || (until !== null && Date.parse(until) > deps.now());
  };
  const linksOf = (serverId: string): ProjectLinkRef[] =>
    store.projectLinks.forTarget('shared', 'server', serverId);

  /** What hardening reads from the Server record and its linked Projects. */
  const hardeningContext: CheckDeps['hardeningContext'] = async (serverId) => ({
    environment: server(serverId).environment,
    expectedPorts: await deps.expectedPorts(serverId),
  });

  const alerts = createAlerts({
    store,
    now: deps.now,
    notify: (notice) => post(notice),
    changed: (alert) => {
      deps.events.broadcast('monitor.alert.changed', { alert: alertView(alert) });
      watched.get(alert.serverId)?.serverEvents.push(null);
    },
  });
  const alertView = (alert: MonitorAlertRecord) => alerts.view(alert, isMuted(alert.serverId));

  /** The Server's boot over a new session as its monitor login, never prompting; null when it can't be reached. */
  async function bootOf(
    serverId: string,
    units: readonly string[],
    signal: AbortSignal,
  ): Promise<BootRead | null> {
    const login = store.monitorServers.get(serverId)?.prefs.loginServerId ?? serverId;
    try {
      const session = await deps.openSession(login, deps.background, signal);
      try {
        return await readBoot(session, units, signal);
      } finally {
        void session.close().catch(() => undefined);
      }
    } catch {
      return null;
    }
  }

  const upkeep = createUpkeep({
    changes: deps.changes,
    store,
    events: deps.events,
    logger: deps.logger,
    now: deps.now,
    sleep: deps.sleep,
    monitorStore: (serverId) => runtime(serverId).store,
    readBoot: bootOf,
    // The scheduler comes after; a change is applied only once the service runs.
    refresh: (serverId, kinds) => scheduler.runNow(serverId, kinds),
    rebootEnded: (serverId, reboot) => {
      const rt = watched.get(serverId);
      if (!rt) return;
      evaluate(rt, rebootFact(reboot, false), false);
      // Its session went down with it: every check runs again, over a new one.
      rt.reconnect = true;
      scheduler.runNow(serverId);
    },
  });

  function post(notice: AlertNotice): void {
    const links = linksOf(notice.serverId);
    const one = links.length === 1 ? links[0] : undefined;
    try {
      deps.notify({
        applet: 'monitor',
        level: notice.level,
        title: notice.title,
        body: notice.body,
        link:
          notice.alertId === null
            ? deps.link('monitor.openServer', { serverId: notice.serverId })
            : deps.link('monitor.openAlert', { alertId: notice.alertId }),
        projectId: one?.projectId ?? null,
        environmentKey: one?.environmentKey ?? null,
      });
    } catch (error) {
      deps.logger.warn('Posting a monitor notification failed', {
        serverId: notice.serverId,
        code: codeOf(error),
      });
    }
  }

  function view(serverId: string): MonitoredServer {
    const rt = runtime(serverId);
    return serverView({
      server: server(serverId),
      row: row(serverId),
      store: rt.store,
      status: rt.status,
      alerts: store.monitorAlerts.liveFor(serverId),
      links: linksOf(serverId),
      now: deps.now(),
    });
  }

  const scans = createScanRunner({
    ...deps,
    runtime,
    // The scheduler comes after; a scan is asked for only once the service runs.
    runNow: (serverId) => scheduler.runNow(serverId, ['scan']),
  });

  function open(serverId: string): Watched {
    const existing = watched.get(serverId);
    if (existing) return existing;
    const created: Watched = {
      serverId,
      name: server(serverId).name,
      store: openMonitorStore(deps.dataDir, serverId),
      access: null,
      counters: null,
      carries: new Map(),
      appRoots: new Map(),
      knownUnits: new Set(),
      memoryLow: 0,
      sessionOpens: [],
      session: null,
      status: { checked: false, lastCheckedAt: null, lastError: null, stopped: null, unreachable: false },
      unreachableChecks: 0,
      hostKeyChanged: false,
      askedBy: null,
      reconnect: false,
      scan: null,
      serverEvents: createThrottle(SERVER_EVENT_MS, () => {
        if (watched.has(serverId))
          deps.events.broadcast('monitor.server.changed', { server: view(serverId) });
      }),
      errorEvents: createThrottle(ERRORS_EVENT_MS, () => {
        const rt = watched.get(serverId);
        if (!rt) return;
        const { groups } = rt.store.errorGroups({ sort: 'lastSeen', limit: 50 }, deps.now());
        deps.events.broadcast('monitor.errors.changed', { serverId, groups });
      }),
    };
    watched.set(serverId, created);
    scans.cancelStale(created.store);
    return created;
  }

  /** Stops checking the Server and following its changes, and closes its runtime. */
  function stop(serverId: string): void {
    upkeep.forget(serverId);
    scheduler.remove(serverId);
    const rt = watched.get(serverId);
    if (rt) close(rt);
    watched.delete(serverId);
  }

  function forget(serverId: string): void {
    stop(serverId);
    focus.delete(serverId);
    live.delete(serverId);
    removeMonitorServerDir(deps.dataDir, serverId);
  }

  function close(rt: Watched): void {
    rt.serverEvents.cancel();
    rt.errorEvents.cancel();
    void rt.session?.close().catch(() => undefined);
    rt.session = null;
    rt.store.close();
  }

  async function sessionOf(rt: Watched, origin: OriginPort, signal: AbortSignal): Promise<SshSession> {
    if (rt.reconnect) {
      rt.reconnect = false;
      void rt.session?.close().catch(() => undefined);
      rt.session = null;
    }
    if (rt.session) return rt.session;
    const login = store.monitorServers.get(rt.serverId)?.prefs.loginServerId ?? rt.serverId;
    const session = await deps.openSession(login, origin, signal);
    rt.sessionOpens = [...rt.sessionOpens.slice(-9), deps.now()];
    const kept = [...watched.values()].filter((w) => w.session !== null).length;
    if (kept < store.settings.get()['monitor.maxSessions']) rt.session = session;
    return session;
  }

  async function run(
    serverId: string,
    kinds: CheckKind[],
    shown: boolean,
    signal: AbortSignal,
  ): Promise<CheckOutcome> {
    const rt = watched.get(serverId);
    // A reboot under way: the checks wait for it (it reconnects and runs them all once it has ended).
    if (!rt || upkeep.rebooting(serverId)) return 'ok';
    // A scan never prompts: alone, it runs as the background does.
    const origin =
      shown && kinds.some((kind) => kind !== 'scan') ? (rt.askedBy ?? deps.background) : deps.background;
    const settings = store.settings.get();
    const prefs = store.monitorServers.get(serverId)?.prefs;
    if (!prefs) {
      // The Server went (its row cascades): forget it, folder included.
      forget(serverId);
      return 'ok';
    }
    let session: SshSession | null = null;
    let outcome: CheckOutcome = 'ok';
    let appended: MonitorLogEntry[] = [];
    const scan = kinds.includes('scan') ? scans.pending(rt) : null;
    try {
      session = await sessionOf(rt, origin, signal);
      const parts = deps.parts();
      const facts = await runChecks(
        rt,
        { kinds, session, prefs, settings, shown, signal },
        {
          ...parts,
          readEol: deps.eol.read,
          readHardening: deps.readHardening,
          hardeningContext,
          logger: deps.logger,
          now: deps.now,
          yieldTo: deps.yieldTo,
          apps: deps.apps,
          siteChecks: deps.siteChecks,
        },
      );
      appended = facts.entries;
      if (scan) await scans.read(rt, scan, session, parts.remote, signal);
      // A new live release: its lockfiles are read again (MON-23).
      if (facts.releaseChanged && !scan) scans.server(serverId, 'release');
      // What the watcher sent while the app was closed is the alerts' before the rules judge this check (MON-37).
      if (facts.watcher) fromWatcher(rt, facts.watcher.alerts);
      const first = !rt.status.checked;
      rt.unreachableChecks = 0;
      rt.hostKeyChanged = false;
      rt.status = {
        checked: true,
        lastCheckedAt: deps.now(),
        lastError: null,
        stopped: null,
        unreachable: false,
      };
      evaluate(
        rt,
        {
          ...facts,
          unreachableChecks: 0,
          hostKeyChanged: false,
          ...rebootFact(upkeep.reboot(serverId), true),
        },
        first || facts.backfill,
      );
      if (facts.errors?.newGroups.length || facts.entries.some((e) => e.groupId !== null))
        rt.errorEvents.push(null);
      const values = facts.sample;
      if (values)
        for (const window of focus.get(serverId)?.values() ?? [])
          deps.events.toOrigin(window, 'monitor.health.sample', {
            serverId,
            at: new Date(deps.now()).toISOString(),
            values: values.slice(0, MONITOR_SAMPLE_VALUES_MAX),
          });
    } catch (error) {
      const code = codeOf(error);
      if (scan) scans.fail(rt, scan, signal.aborted ? 'CANCELLED' : code);
      if (code === 'CANCELLED' || signal.aborted) return 'ok';
      if (rt.session) {
        void rt.session.close().catch(() => undefined);
        rt.session = null;
      }
      const stopped =
        code === 'SSH_HOST_KEY_MISMATCH' ? 'hostKeyChanged' : SIGN_IN.has(code) ? 'needsSignIn' : null;
      if (stopped === 'hostKeyChanged') rt.hostKeyChanged = true;
      if (stopped === null && code !== 'UNSUPPORTED') rt.unreachableChecks += 1;
      rt.status = {
        ...rt.status,
        checked: true,
        lastError: code,
        stopped,
        unreachable: stopped === null && code !== 'UNSUPPORTED',
      };
      evaluate(rt, { unreachableChecks: rt.unreachableChecks, hostKeyChanged: rt.hostKeyChanged }, false);
      deps.logger.warn('A monitor check failed', { serverId, kinds, code });
      outcome = stopped ? 'stopped' : 'failed';
    } finally {
      if (session && session !== rt.session) void session.close().catch(() => undefined);
      if (scan && rt.scan === scan) rt.scan = null;
    }
    if (appended.length > 0)
      for (const window of live.get(serverId)?.values() ?? []) {
        const entries = appended.slice(-500);
        deps.events.toOrigin(window, 'monitor.logs.appended', {
          serverId,
          entries,
          dropped: appended.length - entries.length,
        });
      }
    rt.serverEvents.push(null);
    return outcome;
  }

  function fromWatcher(rt: Watched, fired: readonly WatcherAlert[]): void {
    const since = rt.store.fact('watcherSentAt')?.value;
    const newest = alerts.fromWatcher(fired, {
      serverId: rt.serverId,
      serverName: store.servers.get(rt.serverId)?.name ?? rt.name,
      since: typeof since === 'number' ? since : 0,
    });
    if (newest !== since) rt.store.setFact('watcherSentAt', newest, deps.now());
  }

  function evaluate(rt: Watched, facts: Omit<RuleFacts, 'serverName' | 'now'>, quiet: boolean): void {
    const settings = store.settings.get();
    const prefs = store.monitorServers.get(rt.serverId)?.prefs;
    if (!prefs) return;
    // The name as it is now: a rename shows in the next alert.
    const serverName = store.servers.get(rt.serverId)?.name ?? rt.name;
    const result = evaluateRules({ ...facts, serverName, now: deps.now() }, settings['monitor.rules'], prefs);
    alerts.reconcile(result, {
      serverId: rt.serverId,
      serverName,
      rules: settings['monitor.rules'],
      perHour: settings['monitor.notifications.perServerPerHour'],
      quiet,
      muted: isMuted(rt.serverId),
    });
  }

  /**
   * Every 5 minutes: rollups over the buckets that closed. Hourly: retention, a batch of log lines at a time, and the
   * alerts resolved 90 days ago.
   */
  let swept = 0;
  async function maintain(): Promise<void> {
    const now = deps.now();
    const sweep = now - swept >= SWEEP_MS;
    if (sweep) swept = now;
    const settings = store.settings.get();
    for (const rt of [...watched.values()]) {
      try {
        rt.store.rollup(Math.floor(now / 1000));
        if (!sweep) continue;
        rt.store.sweepSamples(Math.floor(now / 1000));
        rt.store.sweepErrors(now);
        rt.store.sweepState(now);
        const olderThan = now - settings['monitor.logs.retentionDays'] * 86_400_000;
        const maxBytes = settings['monitor.logs.maxMiB'] * 1024 * 1024;
        while (watched.get(rt.serverId) === rt && rt.store.sweepLogs(olderThan, maxBytes, SWEEP_BATCH))
          await deps.yieldTo();
        rt.store.vacuum();
      } catch (error) {
        deps.logger.warn('Monitor upkeep failed', { serverId: rt.serverId, code: codeOf(error) });
      }
    }
    if (sweep) {
      store.monitorAlerts.pruneResolved(new Date(now - ALERTS_KEEP_MS).toISOString());
      sweepProjects();
    }
  }

  const scheduler = createScheduler({
    now: deps.now,
    random: deps.random,
    settings: () => {
      const s = store.settings.get();
      return {
        focusedSeconds: s['monitor.focusedSeconds'],
        backgroundMinutes: s['monitor.backgroundMinutes'],
        concurrency: s['monitor.concurrency'],
      };
    },
    run,
    resumed: (from, to) => {
      for (const rt of watched.values())
        rt.store.addGap(Math.floor(from / 1000), Math.floor(to / 1000), 'notChecked');
    },
  });
  const maintaining = setInterval(() => void maintain(), ROLLUP_MS);
  maintaining.unref?.();
  for (const record of store.monitorServers.list())
    if (record.watching && store.servers.get(record.serverId)) {
      open(record.serverId);
      scheduler.add(record.serverId);
    }
  // §4.12: removing a Server removes its folder, also when it went while no check ran.
  sweepMonitorServerDirs(deps.dataDir, (serverId) => Boolean(store.servers.get(serverId)));
  // A removed Project's scans go at start and with the hourly upkeep (security review of #834: retention).
  function sweepProjects(): void {
    try {
      scans.sweepProjects((projectId) => Boolean(store.projects.get(projectId)));
    } catch (error) {
      deps.logger.warn('Removing a gone Project’s scans failed', { code: codeOf(error) });
    }
  }
  sweepProjects();

  function setPrefs(serverId: string, change: (prefs: MonitorServerPrefs) => MonitorServerPrefs): void {
    store.monitorServers.setPrefs(serverId, change(row(serverId).prefs));
  }

  function originSet(map: Map<string, Map<string, OriginPort>>, serverId: string): Map<string, OriginPort> {
    let set = map.get(serverId);
    if (!set) map.set(serverId, (set = new Map<string, OriginPort>()));
    return set;
  }

  return {
    deps,
    scheduler,
    alerts,
    upkeep,
    watched,
    focus,
    live,
    server,
    runtime,
    view,
    prefs: (serverId) => row(serverId).prefs,
    setPrefs,
    watch(serverId, origin) {
      const target = server(serverId);
      for (const other of watched.keys()) {
        if (other === serverId) continue;
        const record = store.servers.get(other);
        if (record && isSameMachine(record, target))
          throw suiteError('INVALID_INPUT', `${record.name} is the same machine, and it is watched`, {
            data: { reason: 'sameMachineWatched', serverId: other },
          });
      }
      store.monitorServers.watch(serverId, new Date(deps.now()).toISOString());
      const rt = open(serverId);
      rt.askedBy = origin;
      scheduler.add(serverId);
      scheduler.runNow(serverId);
    },
    unwatch(serverId, deleteData) {
      row(serverId);
      stop(serverId);
      focus.delete(serverId);
      live.delete(serverId);
      store.monitorServers.unwatch(serverId);
      if (deleteData) {
        store.monitorAlerts.removeForServer(serverId);
        removeMonitorServerDir(deps.dataDir, serverId);
      }
    },
    deleteData(serverId) {
      row(serverId);
      stop(serverId);
      store.monitorAlerts.removeForServer(serverId);
      removeMonitorServerDir(deps.dataDir, serverId);
      open(serverId);
      scheduler.add(serverId);
      scheduler.runNow(serverId);
    },
    ask(serverId, origin, kinds) {
      const rt = runtime(serverId);
      rt.askedBy = origin;
      // Access is read again over a new session: a group the user just added applies only to sessions opened after it.
      // The next check reconnects, so one already running keeps its session.
      if (kinds === undefined || kinds.includes('access')) rt.reconnect = true;
      if (kinds?.includes('scan')) scans.server(serverId, 'manual');
      const rest = kinds?.filter((kind) => kind !== 'scan');
      if (rest === undefined || rest.length > 0) scheduler.runNow(serverId, rest);
    },
    setFocus(serverId, origin, on) {
      const rt = runtime(serverId);
      const set = originSet(focus, serverId);
      if (on === set.has(origin.id)) return;
      if (on) {
        set.set(origin.id, origin);
        rt.askedBy = origin;
      } else set.delete(origin.id);
      scheduler.focus(serverId, on);
    },
    setLive(serverId, origin, on) {
      runtime(serverId);
      const set = originSet(live, serverId);
      if (on === set.has(origin.id)) return;
      if (on) set.set(origin.id, origin);
      else set.delete(origin.id);
      scheduler.live(serverId, on);
    },
    releaseOrigin(origin) {
      for (const [serverId, set] of focus) if (set.delete(origin.id)) scheduler.focus(serverId, false);
      for (const [serverId, set] of live) if (set.delete(origin.id)) scheduler.live(serverId, false);
      for (const rt of watched.values()) if (rt.askedBy?.id === origin.id) rt.askedBy = null;
    },
    alertView,
    linksOf,
    scan: (target, trigger) =>
      'serverId' in target ? scans.server(target.serverId, trigger) : scans.project(target.projectId),
    scans: (target) => scans.store(target),
    async read(serverId, origin, run, signal = new AbortController().signal) {
      const rt = runtime(serverId);
      const session = await sessionOf(rt, origin, signal);
      try {
        return await run(session);
      } finally {
        if (session !== rt.session) void session.close().catch(() => undefined);
      }
    },
    close() {
      upkeep.close();
      scans.close();
      clearInterval(maintaining);
      scheduler.close();
      for (const rt of watched.values()) close(rt);
      watched.clear();
    },
  };
}
