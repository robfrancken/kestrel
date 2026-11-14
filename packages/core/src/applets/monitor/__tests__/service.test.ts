import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  suiteError,
  type MonitorReboot,
  type MonitorScan,
  type ProjectFile,
  type ServerJob,
  type SuiteError,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EolData } from '#core/eol';
import { logPipeline, type LogPipeline } from '#core/logs';
import type { NotificationInput } from '#core/notifications/service';
import type { ServerChangeProvider } from '#core/servers/changes';
import { BOOT_READ_HEADER } from '#core/servers/reboot';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';
import { monitorApi, type MonitorApi } from '../api';
import type { PrivateRules } from '../inventory/private';
import type { FoundPackage } from '../inventory/types';
import { expectedPorts } from '../projects';
import { createMonitorService, type MonitorInternals } from '../service';
import { monitorServerDir } from '../store';
import {
  discovery,
  draft,
  fakePipeline,
  fakeRemote,
  fakeSession,
  hardeningRead,
  type FakeRemote,
} from './fakes';

// Monitor applet design §4.1–§4.3, §4.11 and §4.13: the service through its API, with fakes of the remote, the log
// pipeline and the SSH session, on a fake clock.

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const WINDOW: OriginPort = { id: 'w1', windowId: 'window-1' };
const BACKGROUND: OriginPort = { id: 'monitor:bg', windowId: null };

const service = (name: string, state: 'running' | 'failed') => ({
  id: `${name}.service`,
  kind: 'systemd' as const,
  name,
  state,
  since: null,
  restarts: 0,
  memoryBytes: null,
  lastResult: null,
});

describe('the monitor service', () => {
  let store: AppStore;
  let dataDir: string;
  let remote: FakeRemote;
  let notices: NotificationInput[];
  let broadcasts: [string, unknown][];
  let routed: [string, string, unknown][];
  let opened: { serverId: string; origin: OriginPort }[];
  let openError: SuiteError | null;
  let internals: MonitorInternals;
  let api: MonitorApi;
  let serverId: string;
  let pipeline: LogPipeline;
  let rules: PrivateRules;
  let eolData: EolData | null;
  let eolReads: number;
  let hardeningError: SuiteError | null;
  let warnings: [string, unknown][];
  /** The Server's boot as a read finds it (§4.9): null while it is down. */
  let boot: { bootId: string; kernel: string; units: Record<string, string> } | null;
  let jobEnds: Map<string, (job: ServerJob) => void>;

  beforeEach(() => {
    pipeline = fakePipeline;
    rules = { patterns: [], unknown: false };
    eolData = null;
    eolReads = 0;
    hardeningError = null;
    warnings = [];
    boot = { bootId: '1111-aaaa', kernel: '6.8.0-49-generic', units: {} };
    jobEnds = new Map();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    store = createMemoryStore();
    dataDir = mkdtempSync(path.join(tmpdir(), 'suite-monitor-service-'));
    remote = fakeRemote();
    notices = [];
    broadcasts = [];
    routed = [];
    opened = [];
    openError = null;
    serverId = store.servers.insert(draft('web-1')).id;
    internals = createMonitorService({
      store,
      events: {
        broadcast: (event, payload) => broadcasts.push([event, payload]),
        toOrigin: (origin, event, payload) => routed.push([origin.id, event, payload]),
      },
      logger: { warn: (message, fields) => warnings.push([message, fields]), info: () => undefined },
      dataDir,
      openSession: (id, origin) => {
        opened.push({ serverId: id, origin });
        if (boot === null) return Promise.reject(suiteError('CONNECTION_LOST', 'Down'));
        return openError
          ? Promise.reject(suiteError(openError.code, openError.message))
          : Promise.resolve(bootSession());
      },
      notify: (input) => notices.push(input),
      link: (commandId, payload) => `suite://${commandId}?${JSON.stringify(payload)}`,
      parts: () => ({ remote, pipeline }),
      readHardening: () =>
        hardeningError
          ? Promise.reject(suiteError(hardeningError.code, hardeningError.message))
          : Promise.resolve(hardeningRead()),
      eol: {
        read: () => {
          eolReads += 1;
          return Promise.resolve({
            os: { product: 'ubuntu', version: '24.04', origin: 'distro' },
            installed: [{ product: 'php', version: '8.1.31', origin: 'ppa' }],
          });
        },
        feed: {
          data: () => eolData,
          ready: () => Promise.resolve(eolData),
          refresh: () => Promise.reject(suiteError('EGRESS_DENIED', 'Off')),
          status: () => ({
            enabled: eolData !== null,
            lastRefreshAt: eolData?.fetchedAt ?? null,
            error: null,
          }),
        },
      },
      apps: () => Promise.resolve([]),
      siteChecks: () => Promise.resolve([]),
      projectRoot: (projectId) => {
        const project = store.projects.get(projectId);
        if (!project) throw suiteError('NOT_FOUND', `No Project ${projectId}`);
        return project.rootPath;
      },
      privateRules: () => Promise.resolve(rules),
      vulns: {
        matchInventory: () =>
          Promise.resolve({
            counts: { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 },
            newFindings: 0,
            fixedFindings: 0,
          }),
        findingsByPackage: () => Promise.resolve(new Map()),
      },
      expectedPorts: (id) => expectedPorts(store, id),
      now: () => Date.now(),
      random: () => 0.5,
      yieldTo: () => Promise.resolve(),
      background: BACKGROUND,
      changes: () => changes,
      sleep: (ms, signal) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, ms);
          signal.addEventListener('abort', () => (clearTimeout(timer), reject(new Error('aborted'))), {
            once: true,
          });
        }),
    });
    api = monitorApi(internals);
  });
  afterEach(() => {
    internals.close();
    rmSync(dataDir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  /** A session that answers the boot read (servers/reboot.ts) from `boot`; the checks use the fake remote. */
  const bootSession = () => {
    const session = fakeSession();
    session.exec = (command: string) => {
      const script = command.slice("bash -c '".length, -1).replace(/'\\''/g, "'");
      if (!script.startsWith(BOOT_READ_HEADER) || boot === null)
        return Promise.reject(suiteError('INTERNAL', 'The fake session runs nothing else'));
      const marker = /K='([0-9a-f]{32})'/.exec(script)?.[1] ?? '';
      const say = (...fields: string[]) => `\u001e${marker}\u001f${fields.join('\u001f')}\n`;
      const units = [...script.matchAll(/'([^']+\.service)'/g)].map(([, unit = '']) => unit);
      return Promise.resolve({
        stdout: [
          say('boot', boot.bootId),
          say('kernel', boot.kernel),
          say('scheduled', Date.now() < T0 + 60_000 ? 'yes' : 'no'),
          ...units.map((unit) => say('unit', unit, boot?.units[unit] ?? 'inactive')),
        ].join(''),
        stderr: '',
        code: 0,
      });
    };
    return session;
  };
  /** {applet.deploy}'s engine through the seam: a reboot's plan, applied as job_1. */
  const changes: ServerChangeProvider = {
    plan: (id, request) =>
      Promise.resolve({
        changeSet: {
          changeSetId: 'cs_1',
          serverId: id,
          serverName: 'web-1',
          request,
          operations: [],
          riskClass: 'provision',
          createdAt: new Date(T0).toISOString(),
          rung: { rung: 'confirm', source: 'default', team: null },
          context: { tag: 'staging', name: 'web-1' },
          hash: 'a'.repeat(64),
          serverReaches: [],
          warnings: [],
          expiresAt: new Date(T0 + 15 * 60_000).toISOString(),
        },
        detail: { area: 'reboot', stops: [], environments: [], siblings: [], kernel: '6.8.0-50-generic' },
      }),
    apply: () => Promise.resolve({ jobId: 'job_1' }),
    onJobEnd: (jobId, listener) => {
      jobEnds.set(jobId, listener);
      return () => jobEnds.delete(jobId);
    },
    cancelReboot: () => Promise.resolve(),
  };

  const settle = () => vi.advanceTimersByTimeAsync(0);
  const checkNow = async (kinds?: ('access' | 'cycle' | 'updates' | 'discovery')[]) => {
    api.check({ serverId, ...(kinds ? { checks: kinds } : {}) }, WINDOW);
    await settle();
  };

  it('reads hardening and certificates with the updates, and keeps the last when that read fails', async () => {
    expect(() => api.hardening({ serverId })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    api.watch({ serverId }, WINDOW);
    await settle();
    const hardening = api.hardening({ serverId });
    expect(hardening.checkedAt).not.toBeNull();
    // Without root: sshd, ufw and other firewalls unread, never passed.
    expect(hardening.unread).toEqual(['sshPasswordLogin', 'sshRootLogin', 'firewallOff']);
    expect(hardening.findings).toEqual([
      {
        id: 'publicPort',
        severity: 'high',
        subject: '0.0.0.0:3306/tcp',
        fix: 'firewall',
        target: null,
        status: 'open',
        firstSeenAt: hardening.checkedAt,
        fixedAt: null,
      },
    ]);
    expect(api.certificates({ serverId }).certificates).toEqual([
      expect.objectContaining({
        serverName: 'shop.example.com',
        expiresAt: '2027-02-01T12:00:00.000Z',
        issuer: 'R11',
      }),
    ]);

    // The linked Project's file expects 3306 to be public: the finding is fixed.
    const project = store.projects.insert({
      rootPath: '/code/shop',
      data: {
        name: 'shop',
        color: null,
        environments: [],
        detected: {
          laravel: true,
          phpConstraint: null,
          nodeEngines: null,
          gitRemote: null,
          defaultBranch: null,
          envDatabase: null,
        },
        lastGoodFile: { monitor: { expectedPorts: [3306] } } as unknown as ProjectFile,
      },
    });
    store.projectLinks.add({
      projectId: project.id,
      environmentKey: 'production',
      applet: 'shared',
      kind: 'server',
      targetId: serverId,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await checkNow(['updates']);
    // The project file is looked for on disk, outside the fake clock.
    await vi.waitFor(() =>
      expect(api.hardening({ serverId }).findings).toEqual([
        expect.objectContaining({ id: 'publicPort', status: 'fixed' }),
      ]),
    );

    // A read that fails keeps the last facts, and the check goes on.
    const before = api.hardening({ serverId });
    hardeningError = { code: 'TOOL_FAILED', message: 'Could not read', retryable: false };
    await checkNow(['updates']);
    await vi.waitFor(() =>
      expect(warnings).toContainEqual([
        'A monitor read failed',
        { serverId, read: 'hardening', code: 'TOOL_FAILED' },
      ]),
    );
    expect(api.hardening({ serverId })).toEqual(before);
    expect(api.list().watched[0]).toMatchObject({ state: 'ok', lastError: null });
  });

  it('reads the versions with the updates and judges them against the end-of-life data when listed', async () => {
    await expect(api.eol({ serverId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    api.watch({ serverId }, WINDOW);
    await settle();
    expect(eolReads).toBe(1);
    // The data off: what runs and where it came from, and no dates.
    const off = await api.eol({ serverId });
    expect(off.dataAt).toBeNull();
    expect(off.items.map((item) => [item.product, item.origin, item.status])).toEqual([
      ['ubuntu', 'distro', 'unknown'],
      ['php', 'ppa', 'unknown'],
    ]);
    eolData = {
      fetchedAt: '2026-11-30T00:00:00.000Z',
      products: {
        ubuntu: [
          {
            name: '24.04',
            isEol: false,
            eolFrom: '2029-05-31',
            isEoas: false,
            eoasFrom: '2029-05-31',
            latest: '24.04.5',
          },
        ],
        php: [
          {
            name: '8.1',
            isEol: true,
            eolFrom: '2025-12-31',
            isEoas: true,
            eoasFrom: '2023-11-25',
            latest: '8.1.34',
          },
        ],
      },
    };
    const on = await api.eol({ serverId });
    expect(on.dataAt).toBe('2026-11-30T00:00:00.000Z');
    expect(on.items).toEqual([
      expect.objectContaining({ product: 'ubuntu', follows: 'os', status: 'supported', severity: null }),
      expect.objectContaining({
        product: 'php',
        follows: 'upstream',
        status: 'ended',
        severity: 'high',
        latest: '8.1.34',
      }),
    ]);
    // A cycle reads no versions; an updates check does.
    await checkNow(['cycle']);
    expect(eolReads).toBe(1);
    await checkNow(['updates']);
    expect(eolReads).toBe(2);
    await expect(api.eol({ projectId: 'no-such-project' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('watches a Server: lists it, runs a first check of every kind in the asking window, and fills its page', async () => {
    expect(api.list().available).toEqual([expect.objectContaining({ serverId, sameMachineAs: null })]);
    api.watch({ serverId }, WINDOW);
    await settle();
    expect(remote.calls).toEqual(['access', 'discovery', 'updates', 'cycle']);
    expect(opened).toEqual([{ serverId, origin: WINDOW }]);
    const { watched, available } = api.list();
    expect(available).toEqual([]);
    expect(watched[0]).toMatchObject({
      serverId,
      name: 'web-1',
      state: 'ok',
      os: { id: 'ubuntu' },
      access: { login: 'deploy' },
    });
    const detail = api.get({ serverId });
    expect(detail).toMatchObject({
      facts: { cores: 2 },
      disks: [{ mount: '/' }],
      topProcesses: [{ name: 'php-fpm8.3' }],
    });
    expect(api.updates({ serverId })).toMatchObject({ family: 'apt', pending: [] });
    expect(api.sources({ serverId })).toEqual([expect.objectContaining({ id: 'laravel', enabled: true })]);
    expect(broadcasts.some(([event]) => event === 'monitor.server.changed')).toBe(true);
  });

  it('refuses a second record of a machine already watched, naming it', async () => {
    api.watch({ serverId }, WINDOW);
    const twin = store.servers.insert(draft('web-1-root', 'web-1.example.com')).id;
    expect(api.list().available).toEqual([
      expect.objectContaining({ serverId: twin, sameMachineAs: serverId }),
    ]);
    expect(() => api.watch({ serverId: twin }, WINDOW)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'sameMachineWatched', serverId } }),
    );
    const other = store.servers.insert(draft('db-1')).id;
    expect(() => api.setLogin({ serverId, loginServerId: other }, WINDOW)).toThrow(
      expect.objectContaining({ data: { reason: 'otherMachine' } }),
    );
    expect(api.setLogin({ serverId, loginServerId: twin }, WINDOW)).toMatchObject({ serverId });
    await settle();
    expect(opened.at(-1)?.serverId).toBe(twin);
  });

  it('opens serviceDown on the second failed check, notifies with a link to the alert, and recovers', async () => {
    remote.next.cycle.services = [service('nginx', 'failed')];
    api.watch({ serverId }, WINDOW);
    await settle();
    expect(store.monitorAlerts.liveFor(serverId)).toEqual([]);
    await checkNow(['cycle']);
    const [alert] = store.monitorAlerts.liveFor(serverId);
    expect(alert).toMatchObject({ ruleId: 'serviceDown', subject: 'nginx.service' });
    expect(notices).toEqual([
      expect.objectContaining({
        applet: 'monitor',
        level: 'error',
        title: 'web-1 · nginx is down',
        link: `suite://monitor.openAlert?${JSON.stringify({ alertId: alert!.alertId })}`,
      }),
    ]);
    expect(api.list().watched[0]).toMatchObject({ state: 'problem', counts: { alerts: 1, servicesDown: 1 } });
    expect(broadcasts.some(([event]) => event === 'monitor.alert.changed')).toBe(true);

    remote.next.cycle.services = [service('nginx', 'running')];
    await checkNow(['cycle']);
    await checkNow(['cycle']);
    expect(store.monitorAlerts.liveFor(serverId)).toEqual([]);
    expect(notices.at(-1)).toMatchObject({ level: 'success', title: 'web-1 · nginx is back' });
  });

  it('takes what the watcher sent while the app was closed: its samples, and its alerts, notified no second time', async () => {
    const now = Math.floor(Date.now() / 1000);
    remote.next.cycle.services = [service('nginx', 'failed')];
    remote.next.watcher = {
      ...remote.next.watcher,
      user: true,
      alerts: [
        {
          ruleId: 'serviceDown',
          subject: 'nginx.service',
          severity: 'high',
          state: 'firing',
          firedAt: (now - 600) * 1000,
          sentAt: (now - 600) * 1000,
          via: 'webhook',
          size: 1,
          title: 'nginx is down',
        },
      ],
      samples: [{ at: now - 900, values: [{ metric: 'load.1', series: null, value: 0.7 }] }],
    };
    api.watch({ serverId }, WINDOW);
    await settle();
    // A Server never sampled backfills the week the watcher keeps.
    expect(remote.watcherSince).toEqual([now - 7 * 86_400]);
    const [alert] = store.monitorAlerts.liveFor(serverId);
    expect(alert).toMatchObject({ sentByWatcher: { via: 'webhook' } });
    await checkNow(['cycle']);
    expect(notices.filter((notice) => notice.title.includes('nginx'))).toEqual([]);
    const load = api.series({
      serverId,
      metrics: ['load.1'],
      from: new Date((now - 3600) * 1000).toISOString(),
      to: new Date((now + 60) * 1000).toISOString(),
      maxPoints: 100,
    });
    expect(load.series[0]?.points[0]).toMatchObject({ avg: 0.7 });
  });

  it('asks each site nginx serves with the cycle, lists it, and opens siteDown after 2 checks (WP 16.22)', async () => {
    remote.next.discovery = discovery({ sites: [{ name: 'shop.example.com', tls: true, port: 443 }] });
    remote.next.cycle.sites = [{ name: 'shop.example.com', path: '/', status: 503, ms: 40 }];
    api.watch({ serverId }, WINDOW);
    await settle();
    expect(remote.siteChecks.at(-1)).toEqual([
      { name: 'shop.example.com', path: '/', tls: true, port: 443, expect: null, projectId: null },
    ]);
    await checkNow(['cycle']);
    expect(api.sites({ serverId }).sites).toEqual([
      expect.objectContaining({
        name: 'shop.example.com',
        path: '/',
        status: 503,
        ms: 40,
        p95Ms: 40,
        state: 'down',
      }),
    ]);
    expect(store.monitorAlerts.liveFor(serverId)).toContainEqual(
      expect.objectContaining({ ruleId: 'siteDown', subject: 'shop.example.com/', severity: 'high' }),
    );
    const series = api.series({
      serverId,
      metrics: ['site.status'],
      from: new Date(Date.now() - 3_600_000).toISOString(),
      to: new Date(Date.now() + 60_000).toISOString(),
      maxPoints: 100,
    });
    expect(series.series[0]).toMatchObject({ metric: 'site.status', series: 'shop.example.com/' });
  });

  it('shows a disk-full forecast on a disk row from its hourly use (WP 16.23)', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    const rt = internals.runtime(serverId);
    const now = Math.floor(Date.now() / 3_600_000) * 3600;
    // 1% a day for 3 days, at 80% now: full in about 20 days.
    for (let ago = 72; ago >= 1; ago--)
      rt.store.writeSamples(now - ago * 3600, [{ metric: 'disk.used', series: '/', value: 80 - ago / 24 }]);
    rt.store.rollup(now);
    expect(api.get({ serverId }).disks).toEqual([expect.objectContaining({ mount: '/', fullInDays: 20 })]);
  });

  it('stores redacted lines, groups errors, and sends lines to a window that follows them', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    api.live({ serverId, on: true }, WINDOW);
    remote.next.cycle.chunks = [
      {
        sourceId: 'laravel',
        text: 'INFO started\nERROR order 7 failed secret=abc\nERROR order 9 failed secret=def\n',
        cursor: { offset: 99 },
        skippedBytes: 0,
        backfill: false,
      },
    ];
    await vi.advanceTimersByTimeAsync(5000);
    const { groups } = api.errors({});
    expect(groups).toEqual([
      expect.objectContaining({ count: 2, title: 'ERROR order <n> failed secret=[redacted]' }),
    ]);
    expect(api.search({ serverId, filter: { text: 'order 9' } }).entries[0]?.message).toBe(
      'ERROR order 9 failed secret=[redacted]',
    );
    const appended = routed.filter(([origin, event]) => origin === 'w1' && event === 'monitor.logs.appended');
    expect(appended).toHaveLength(1);
    // A new group from an app source alerts, naming the source, never the line.
    expect(notices).toEqual([expect.objectContaining({ title: 'web-1 · A new error in shop laravel.log' })]);
    expect(JSON.stringify(notices)).not.toContain('secret');
    // Read when the window turned live logs on.
    expect(api.sources({ serverId })[0]).toMatchObject({ lastReadAt: new Date(T0).toISOString() });
  });

  it('marks the Server needsSignIn when a background check would prompt, and stops until a window asks', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    openError = { code: 'SECRET_UNAVAILABLE', message: 'No secret' } as SuiteError;
    internals.runtime(serverId).session = null;
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(api.list().watched[0]).toMatchObject({ state: 'needsSignIn', lastError: 'SECRET_UNAVAILABLE' });
    expect(opened.at(-1)?.origin).toBe(BACKGROUND);
    const tries = opened.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(opened).toHaveLength(tries);
    openError = null;
    await checkNow(['cycle']);
    expect(api.list().watched[0]?.state).toBe('ok');
  });

  it('opens a critical hostKeyChanged alert when the host key no longer matches', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    openError = { code: 'SSH_HOST_KEY_MISMATCH', message: 'Changed' } as SuiteError;
    internals.runtime(serverId).session = null;
    await checkNow(['cycle']);
    expect(store.monitorAlerts.live(serverId, 'hostKeyChanged', null)).toMatchObject({
      severity: 'critical',
    });
    expect(api.list().watched[0]?.state).toBe('hostKeyChanged');
  });

  it('keeps alerts but notifies nothing while muted', async () => {
    remote.next.cycle.services = [service('nginx', 'failed')];
    api.watch({ serverId }, WINDOW);
    await settle();
    api.mute({ serverId, until: 'forever' });
    await checkNow(['cycle']);
    expect(store.monitorAlerts.liveFor(serverId)).toHaveLength(1);
    expect(notices).toEqual([]);
    expect(api.alerts({}).alerts[0]?.muted).toBe(true);
    expect(() => api.mute({ serverId, until: 'soon' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('adds, turns off and removes file sources; only an added one can be removed', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    const added = api.addSource({ serverId, path: '/srv/app/worker.log', kind: 'worker' });
    expect(added).toMatchObject({
      origin: 'file',
      locator: '/srv/app/worker.log',
      root: false,
      enabled: true,
    });
    api.setSource({ serverId, sourceId: added.id, enabled: false });
    expect(api.sources({ serverId }).find((s) => s.id === added.id)?.enabled).toBe(false);
    expect(() => api.removeSource({ serverId, sourceId: 'laravel' })).toThrow(
      expect.objectContaining({ data: { reason: 'notRemovable' } }),
    );
    expect(() => api.setSource({ serverId, sourceId: 'nope', enabled: true })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    api.removeSource({ serverId, sourceId: added.id });
    expect(api.sources({ serverId }).map((s) => s.id)).toEqual(['laravel']);
  });

  it('reconnects for Check now, so a group the login was just given applies', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    expect(opened).toHaveLength(1);
    // A cycle reuses the session it keeps.
    await checkNow(['cycle']);
    expect(opened).toHaveLength(1);
    // Every check, or access, reads over a new one.
    await checkNow();
    expect(opened).toHaveLength(2);
    await checkNow(['access']);
    expect(opened).toHaveLength(3);
  });

  it('refuses a cursor it didn’t give out, and ids it doesn’t watch', () => {
    expect(() => api.errors({ cursor: 'garbage' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'invalidRange' } }),
    );
    expect(() => api.get({ serverId })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => api.errorGroup({ groupId: 'x' })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it('stops watching, and with Delete local data removes the folder and the alerts', async () => {
    remote.next.cycle.services = [service('nginx', 'failed')];
    api.watch({ serverId }, WINDOW);
    await settle();
    await checkNow(['cycle']);
    expect(existsSync(monitorServerDir(dataDir, serverId))).toBe(true);
    api.unwatch({ serverId, deleteData: true });
    expect(existsSync(monitorServerDir(dataDir, serverId))).toBe(false);
    expect(store.monitorAlerts.liveFor(serverId)).toEqual([]);
    expect(api.list().watched).toEqual([]);
    const calls = remote.calls.length;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(remote.calls).toHaveLength(calls);
  });

  describe('a reboot (WP 16.19)', () => {
    const signal = new AbortController().signal;
    const rebootStates = () =>
      broadcasts
        .filter(([event]) => event === 'monitor.reboot.changed')
        .map(([, payload]) => (payload as { reboot: MonitorReboot }).reboot.state);
    const reboot = async () => {
      remote.next.cycle.services = [service('nginx', 'running')];
      api.watch({ serverId }, WINDOW);
      await settle();
      const plan = await api.planChange(serverId, { area: 'reboot' }, WINDOW, signal);
      await api.applyChange('reboot', { planId: plan.planId, hash: plan.hash }, WINDOW, signal);
      remote.calls = [];
      jobEnds.get('job_1')?.({ jobId: 'job_1', state: 'succeeded' } as ServerJob);
    };

    it('waits for the Server with its checks on hold, checks it once back, then runs every check again', async () => {
      await reboot();
      const start = opened.length;
      // A minute later it goes down; nothing checks it meanwhile.
      await vi.advanceTimersByTimeAsync(65_000);
      boot = null;
      await checkNow(['cycle']);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(remote.calls).toEqual([]);
      boot = { bootId: '2222-bbbb', kernel: '6.8.0-50-generic', units: { 'nginx.service': 'active' } };
      await vi.advanceTimersByTimeAsync(20_000);
      expect(rebootStates()).toEqual(['scheduled', 'goingDown', 'returning', 'verifying', 'done']);
      expect(api.reboot({ serverId })).toMatchObject({
        state: 'done',
        kernel: '6.8.0-50-generic',
        servicesDown: [],
      });
      expect(remote.calls).toEqual(['access', 'discovery', 'updates', 'cycle']);
      expect(store.monitorAlerts.liveFor(serverId)).toEqual([]);
      // The boot was read over new sessions as the monitor login, never prompting; then the checks reconnected.
      const reads = opened.slice(start, -1);
      expect(reads.length).toBeGreaterThan(0);
      expect(reads.every((open) => open.serverId === serverId && open.origin === BACKGROUND)).toBe(true);
    });

    it('fires rebootFailed when the Server doesn’t come back, and resolves it once checks reach it again', async () => {
      await reboot();
      await vi.advanceTimersByTimeAsync(65_000);
      boot = null;
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      expect(rebootStates().at(-1)).toBe('notBack');
      const [alert] = store.monitorAlerts.liveFor(serverId);
      expect(alert).toMatchObject({
        ruleId: 'rebootFailed',
        title: 'web-1 · Didn’t come back after the reboot',
      });
      expect(notices.at(-1)).toMatchObject({
        level: 'error',
        title: 'web-1 · Didn’t come back after the reboot',
      });

      boot = { bootId: '2222-bbbb', kernel: '6.8.0-50-generic', units: {} };
      await checkNow(['cycle']);
      await checkNow(['cycle']);
      expect(store.monitorAlerts.liveFor(serverId)).toEqual([]);
    });
  });

  it('forgets a window’s focus and live logs when it goes away', async () => {
    api.watch({ serverId }, WINDOW);
    await settle();
    api.focus({ serverId }, WINDOW, true);
    api.live({ serverId, on: true }, WINDOW);
    internals.releaseOrigin(WINDOW);
    remote.calls = [];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(remote.calls).toEqual([]);
  });

  describe('scans (WP 16.10)', () => {
    const pkg = (name: string, extra: Partial<FoundPackage> = {}): FoundPackage => ({
      ecosystem: 'npm',
      name,
      version: '1.0.0',
      dev: false,
      privateSource: false,
      ...extra,
    });
    const scanEvents = () =>
      broadcasts
        .filter(([event]) => event === 'monitor.scan.changed')
        .map(([, payload]) => (payload as { scan: MonitorScan }).scan);
    const release = (name: string | null) =>
      discovery({
        releases: [{ appPath: '/var/www/shop', livePath: '/var/www/shop/current', release: name }],
      });

    beforeEach(() => {
      remote.next.inventory = {
        os: {
          scope: 'os',
          format: 'dpkg',
          file: null,
          state: 'ok',
          packages: [pkg('openssl', { ecosystem: 'Ubuntu:24.04:LTS', version: '3.0.13-0ubuntu3.4' })],
        },
        apps: [
          {
            app: 'shop',
            files: [
              {
                scope: 'frontend',
                format: 'packageLock',
                file: 'package-lock.json',
                state: 'ok',
                packages: [pkg('@acme/ui'), pkg('axios', { version: '1.6.0' }), pkg('vite', { dev: true })],
              },
            ],
          },
        ],
      };
      rules = { patterns: ['@acme/*'], unknown: false };
    });

    it('scans a Server when asked: its inventory over the check’s session, private names by the project file', async () => {
      api.watch({ serverId }, WINDOW);
      await settle();
      // The kept session closed: a scan alone opens its own as the background does, so it can't prompt.
      internals.runtime(serverId).session = null;
      const { scanId } = api.runScan({ serverId });
      // One scan per target at a time: a second run joins it.
      expect(api.runScan({ serverId })).toEqual({ scanId });
      await settle();
      expect(remote.calls.at(-1)).toBe('inventory');
      expect(opened.at(-1)).toEqual({ serverId, origin: BACKGROUND });
      const scan = api.scan({ scanId });
      expect(scan).toMatchObject({
        target: { serverId },
        trigger: 'manual',
        state: 'done',
        step: null,
        packages: 4,
        private: 1,
        error: null,
      });
      expect(scan.files).toEqual([
        { scope: 'os', format: 'dpkg', location: { kind: 'os' }, state: 'ok', packages: 1 },
        {
          scope: 'frontend',
          format: 'packageLock',
          location: { kind: 'release', app: 'shop', file: 'package-lock.json', dev: false },
          state: 'ok',
          packages: 3,
        },
      ]);
      // Inventory, then matching (WP 16.11), then done.
      expect(scanEvents().map((s) => [s.scanId, s.state, s.step])).toEqual([
        [scanId, 'running', 'inventory'],
        [scanId, 'running', 'matching'],
        [scanId, 'done', null],
      ]);
      expect(api.scans({ serverId }).scans.map((s) => s.scanId)).toEqual([scanId]);

      const { items, nextCursor } = await api.inventory({ serverId });
      expect(nextCursor).toBeNull();
      expect(items.map((i) => [i.package.name, i.scope, i.check])).toEqual([
        ['openssl', 'os', 'unchecked'],
        ['@acme/ui', 'frontend', 'private'],
        ['axios', 'frontend', 'unchecked'],
        ['vite', 'frontend', 'unchecked'],
      ]);
      expect(items.find((i) => i.package.name === 'vite')?.location).toEqual({
        kind: 'release',
        app: 'shop',
        file: 'package-lock.json',
        dev: true,
      });
      expect((await api.inventory({ serverId, check: 'private' })).items.map((i) => i.package.name)).toEqual([
        '@acme/ui',
      ]);
      expect((await api.inventory({ serverId, scope: 'os', query: 'ssl' })).items).toHaveLength(1);
    });

    it('runs one through Check now, and fails it at once while the Server needs the user', async () => {
      api.watch({ serverId }, WINDOW);
      await settle();
      api.check({ serverId, checks: ['scan'] }, WINDOW);
      await settle();
      expect(scanEvents().at(-1)).toMatchObject({ trigger: 'manual', state: 'done' });

      openError = suiteError('SSH_AUTH_FAILED', 'denied');
      internals.runtime(serverId).session = null;
      await checkNow(['cycle']);
      remote.calls = [];
      const { scanId } = api.runScan({ serverId });
      expect(api.scan({ scanId })).toMatchObject({ state: 'failed', error: 'SSH_AUTH_FAILED' });
      await settle();
      expect(remote.calls).toEqual([]);
    });

    it('scans daily, not again within the day, and again when a live release changes', async () => {
      remote.next.discovery = release('/var/www/shop/releases/1');
      api.watch({ serverId }, WINDOW);
      await settle();
      expect(remote.calls).not.toContain('inventory');
      // The daily scan comes within a tenth of a day of watching.
      await vi.advanceTimersByTimeAsync(3 * 3_600_000);
      expect(
        scanEvents()
          .filter((s) => s.state === 'done')
          .map((s) => s.trigger),
      ).toEqual(['daily']);
      remote.calls = [];
      await checkNow(['discovery']);
      expect(remote.calls).toEqual(['discovery']);
      remote.next.discovery = release('/var/www/shop/releases/2');
      await checkNow(['discovery']);
      // The rescan runs as the Server's next check, once this one ends.
      await vi.waitFor(() =>
        expect(scanEvents().at(-1)).toMatchObject({ trigger: 'release', state: 'done' }),
      );
      expect(remote.calls).toEqual(['discovery', 'discovery', 'inventory']);
    });

    it('cancels a scan the core left running, and fails one whose read fails with its code only', async () => {
      api.watch({ serverId }, WINDOW);
      await settle();
      const { scanId } = api.runScan({ serverId });
      api.unwatch({ serverId, deleteData: false });
      api.watch({ serverId }, WINDOW);
      expect(api.scan({ scanId })).toMatchObject({ state: 'cancelled', error: null });
      await settle();

      remote.inventory = () =>
        Promise.reject(suiteError('TOOL_FAILED', 'Could not scan the server (exit 1).'));
      const failed = api.runScan({ serverId }).scanId;
      await settle();
      expect(api.scan({ scanId: failed })).toMatchObject({ state: 'failed', error: 'TOOL_FAILED' });
    });

    it('scans a local Project’s lockfiles in the core', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'suite-monitor-project-'));
      try {
        writeFileSync(
          path.join(root, 'package-lock.json'),
          JSON.stringify({
            lockfileVersion: 3,
            packages: {
              'node_modules/axios': {
                version: '1.6.0',
                resolved: 'https://registry.npmjs.org/axios/-/a.tgz',
              },
              'node_modules/@acme/ui': {
                version: '3.0.0',
                resolved: 'https://registry.npmjs.org/@acme/ui/-/u.tgz',
              },
            },
          }),
        );
        const projectId = store.projects.insert({
          rootPath: root,
          data: { name: 'shop', color: null, environments: [], detected: {} as never, lastGoodFile: null },
        }).id;
        expect(api.scans({ projectId }).scans).toEqual([]);
        const { scanId } = api.runScan({ projectId });
        await vi.waitFor(() => expect(api.scan({ scanId }).state).toBe('done'));
        expect(api.scan({ scanId })).toMatchObject({ target: { projectId }, packages: 2, private: 1 });
        expect(
          (await api.inventory({ projectId })).items.map((i) => [
            i.package.name,
            i.scope,
            i.check,
            i.location,
          ]),
        ).toEqual([
          [
            '@acme/ui',
            'project',
            'private',
            { kind: 'project', projectId, file: 'package-lock.json', dev: false },
          ],
          [
            'axios',
            'project',
            'unchecked',
            { kind: 'project', projectId, file: 'package-lock.json', dev: false },
          ],
        ]);
        // A removed Project's scans go with the hourly upkeep (security review of #834: retention).
        const scansDir = path.join(dataDir, 'monitor-projects', projectId);
        expect(existsSync(scansDir)).toBe(true);
        store.projects.remove(projectId);
        await vi.advanceTimersByTimeAsync(2 * 3_600_000);
        expect(existsSync(scansDir)).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    /** endoflife.date's PHP 8.1, Node 20 and Laravel 11, all past their end of life on the test's day. */
    const endedData = (): EolData => {
      const ended = (name: string, latest: string) => ({
        name,
        isEol: true,
        eolFrom: '2026-04-30',
        isEoas: true,
        eoasFrom: '2025-10-01',
        latest,
      });
      return {
        fetchedAt: '2026-11-30T00:00:00.000Z',
        products: {
          php: [ended('8.1', '8.1.34')],
          nodejs: [ended('20', '20.19.5')],
          laravel: [ended('11', '11.57.1')],
        },
      };
    };

    it('lists a Server’s Laravel from its last scan, judged by upstream’s dates', async () => {
      remote.next.inventory.apps[0]!.files.push({
        scope: 'backend',
        format: 'composerInstalled',
        file: 'vendor/composer/installed.json',
        state: 'ok',
        packages: [pkg('laravel/framework', { ecosystem: 'Packagist', version: '11.30.0' })],
      });
      api.watch({ serverId }, WINDOW);
      await settle();
      expect((await api.eol({ serverId })).items.map((item) => item.product)).toEqual(['ubuntu', 'php']);
      const { scanId } = api.runScan({ serverId });
      await settle();
      expect(api.scan({ scanId }).state).toBe('done');
      eolData = endedData();
      expect((await api.eol({ serverId })).items.at(-1)).toEqual(
        expect.objectContaining({
          product: 'laravel',
          version: '11.30.0',
          origin: 'upstream',
          follows: 'upstream',
          status: 'ended',
          severity: 'high',
          latest: '11.57.1',
          where: { kind: 'server' },
        }),
      );
    });

    it('lists a Project’s runtimes from its own files, and its Laravel once a scan read its lockfile', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'suite-monitor-project-'));
      try {
        writeFileSync(path.join(root, 'composer.json'), JSON.stringify({ require: { php: '^8.1' } }));
        writeFileSync(path.join(root, 'package.json'), JSON.stringify({ engines: { node: '>=20' } }));
        writeFileSync(
          path.join(root, 'composer.lock'),
          JSON.stringify({
            packages: [
              {
                name: 'laravel/framework',
                version: 'v11.30.0',
                'notification-url': 'https://packagist.org/downloads/',
              },
            ],
            'packages-dev': [],
          }),
        );
        const projectId = store.projects.insert({
          rootPath: root,
          data: { name: 'shop', color: null, environments: [], detected: {} as never, lastGoodFile: null },
        }).id;
        // The data off, and no scan yet: what the files ask for, without dates.
        const before = await api.eol({ projectId });
        expect(before.dataAt).toBeNull();
        expect(before.items.map((item) => [item.product, item.version, item.status, item.where])).toEqual([
          ['php', '8.1', 'unknown', { kind: 'project', projectId }],
          ['nodejs', '20', 'unknown', { kind: 'project', projectId }],
        ]);

        const { scanId } = api.runScan({ projectId });
        await vi.waitFor(() => expect(api.scan({ scanId }).state).toBe('done'));
        eolData = endedData();
        const after = await api.eol({ projectId });
        expect(after.dataAt).toBe('2026-11-30T00:00:00.000Z');
        expect(after.items.map((item) => [item.product, item.version, item.status, item.latest])).toEqual([
          ['php', '8.1', 'ended', null],
          ['nodejs', '20', 'ended', null],
          ['laravel', '11.30.0', 'ended', '11.57.1'],
        ]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it('refuses a target it doesn’t know, and a scan id that isn’t one', async () => {
      expect(() => api.runScan({ projectId: 'no-such-project' })).toThrow(
        expect.objectContaining({ code: 'NOT_FOUND' }),
      );
      expect(() => api.scans({ serverId })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      expect(() => api.scan({ scanId: 'scan_0' })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
      await expect(api.inventory({ serverId, cursor: 'garbage' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      api.watch({ serverId }, WINDOW);
      await expect(api.inventory({ serverId, cursor: 'garbage' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'invalidRange' },
      });
    });
  });

  describe('with the real log pipeline (WP 16.4)', () => {
    const SECRETS = ['abc123def456', 'hunter2-hunter2'];
    const NGINX_ACCESS = [
      '203.0.113.9 - - [01/Dec/2026:11:00:00 +0100] "GET / HTTP/1.1" 200 5120 "-" "Mozilla/5.0" 0.012',
      '203.0.113.9 - - [01/Dec/2026:11:00:01 +0100] "GET /orders/42?page=2 HTTP/2.0" 502 157 "-" "Mozilla/5.0" 0.051',
      '198.51.100.7 - - [01/Dec/2026:11:00:02 +0100] "GET /orders/43 HTTP/2.0" 502 157 "-" "curl/8.5.0" 30.001',
    ].join('\n');
    const NGINX_ERROR =
      '2026/12/01 11:00:01 [error] 1234#1234: *5 connect() failed (111: Connection refused) while connecting to ' +
      'upstream, client: 203.0.113.9, server: shop.example.com, request: "GET /orders/42?token=abc123def456 HTTP/2.0", ' +
      'upstream: "http://127.0.0.1:8000/orders/42?token=abc123def456", host: "shop.example.com"';
    const RELEASE = '/var/www/shop/releases/20261201093000';
    const LARAVEL = [
      "[2026-12-01 10:00:01] production.ERROR: SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry 'ada@example.com' for key 'users.users_email_unique' " +
        `{"userId":12,"password":"hunter2-hunter2","exception":"[object] (Illuminate\\\\Database\\\\UniqueConstraintViolationException(code: 23000): SQLSTATE[23000]: Integrity constraint violation: 1062 Duplicate entry 'ada@example.com' for key 'users.users_email_unique' at ${RELEASE}/vendor/laravel/framework/src/Illuminate/Database/Connection.php:817)`,
      '[stacktrace]',
      `#0 ${RELEASE}/vendor/laravel/framework/src/Illuminate/Database/Connection.php(771): Illuminate\\\\Database\\\\Connection->runQueryCallback()`,
      `#1 ${RELEASE}/app/Actions/RegisterUser.php(24): Illuminate\\\\Database\\\\Eloquent\\\\Model->save()`,
      '#2 {main}',
      '"}',
    ].join('\n');

    const source = (
      id: string,
      kind: 'nginxAccess' | 'nginxError' | 'laravel',
      locator: string,
      appRoot: string | null,
    ) => ({
      id,
      kind,
      origin: 'file' as const,
      label: id,
      locator,
      root: false,
      available: true,
      reason: null,
      maskedBy: 'shape' as const,
      appRoot,
    });
    const chunk = (sourceId: string, text: string) => ({
      sourceId,
      text: `${text}\n`,
      cursor: { offset: text.length + 1 },
      skippedBytes: 0,
      backfill: false,
    });

    beforeEach(async () => {
      pipeline = logPipeline;
      remote.next.discovery = discovery({
        sources: [
          source('nginx-access', 'nginxAccess', '/var/log/nginx/access.log', null),
          source('nginx-error', 'nginxError', '/var/log/nginx/error.log', null),
          source(
            'laravel',
            'laravel',
            '/var/www/shop/shared/storage/logs/laravel.log',
            '/var/www/shop/current',
          ),
        ],
      });
      api.watch({ serverId }, WINDOW);
      await settle();
    });

    it('stores 5xx access lines, groups them by path and status, and counts every request', async () => {
      remote.next.cycle.chunks = [chunk('nginx-access', NGINX_ACCESS)];
      await checkNow(['cycle']);
      const stored = api.search({ serverId, filter: { sourceIds: ['nginx-access'] } }).entries;
      expect(stored.map((e) => e.level)).toEqual([4, 4]);
      const groups = api.errors({ serverId }).groups;
      expect(groups).toEqual([
        expect.objectContaining({ kind: 'nginxAccess', count: 2, title: 'GET /orders/<n> 502' }),
      ]);
      expect(stored.every((e) => e.groupId === groups[0]?.groupId)).toBe(true);
      const now = Date.now();
      const series = api.series({
        serverId,
        metrics: ['http.requests', 'http.5xx'],
        from: new Date(now - 60_000).toISOString(),
        to: new Date(now + 60_000).toISOString(),
        maxPoints: 10,
      });
      expect(Object.fromEntries(series.series.map((s) => [s.metric, s.points.at(-1)?.avg]))).toEqual({
        'http.requests': 3,
        'http.5xx': 2,
      });
    });

    it('redacts an nginx error’s query before it is stored, and groups it without the client', async () => {
      remote.next.cycle.chunks = [chunk('nginx-error', NGINX_ERROR)];
      await checkNow(['cycle']);
      const [entry] = api.search({ serverId, filter: { sourceIds: ['nginx-error'] } }).entries;
      expect(entry?.message).toContain('token=[redacted]');
      const [group] = api.errors({ serverId }).groups;
      expect(group).toMatchObject({ kind: 'nginxError', level: 4 });
      expect(group?.title).not.toContain('203.0.113.9');
    });

    it('assembles a Laravel exception across lines, ends it on a quiet cycle, and groups it by its in-app frame', async () => {
      remote.next.cycle.chunks = [chunk('laravel', LARAVEL)];
      await checkNow(['cycle']);
      // The entry stays open at the end of the chunk; the next cycle, with nothing new, ends it.
      await checkNow(['cycle']);
      const entries = api.search({ serverId, filter: { sourceIds: ['laravel'] } }).entries;
      expect(entries).toHaveLength(1);
      expect(entries[0]?.detail).toContain('[stacktrace]');
      const group = api.errorGroup({ groupId: entries[0]!.groupId! });
      expect(group).toMatchObject({ kind: 'laravel', count: 1 });
      expect(group.title).toContain('UniqueConstraintViolationException');
      expect(group.culprit).toContain('app/Actions/RegisterUser.php');
      expect(group.culprit).not.toContain('releases/');
      expect(group.firstRelease).toBe('20261201093000');
      // A new group from an app source alerts by its source's name.
      expect(notices.at(-1)).toMatchObject({ title: 'web-1 · A new error in laravel' });
    });

    it('lets none of the planted secrets reach the store, an event or a notification', async () => {
      remote.next.cycle.chunks = [
        chunk('nginx-access', NGINX_ACCESS),
        chunk('nginx-error', NGINX_ERROR),
        chunk('laravel', LARAVEL),
      ];
      api.live({ serverId, on: true }, WINDOW);
      await checkNow(['cycle']);
      await checkNow(['cycle']);
      const stored = JSON.stringify([
        api.search({ serverId, filter: {} }).entries,
        api.errors({}).groups.map((g) => api.errorGroup({ groupId: g.groupId })),
        broadcasts,
        routed,
        notices,
      ]);
      for (const secret of SECRETS) expect(stored).not.toContain(secret);
    });
  });
});
