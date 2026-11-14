import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  suiteError,
  type MonitorChangeDetail,
  type MonitorReboot,
  type ServerChangeSet,
  type ServerJob,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MonitorChangeRequest, ServerChangeProvider } from '#core/servers/changes';
import type { BootRead } from '#core/servers/reboot';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';
import type { CheckKind } from '../scheduler';
import { openMonitorStore, type MonitorStore } from '../store';
import { createUpkeep, type Upkeep } from '../upkeep';
import { draft, updates } from './fakes';

// Monitor applet design §4.9 (MON-32–MON-34; WP 16.19): updates, a reboot and restarts through the engine's seam,
// with a fake seam, a fake clock and a Server whose boot the test scripts.

const T0 = Date.UTC(2026, 10, 14, 10, 0, 0);
const WINDOW: OriginPort = { id: 'w1', windowId: 'window-1' };
const HASH = 'a'.repeat(64);

const running = (name: string, watched = true) => ({
  id: `${name}.service`,
  kind: 'systemd' as const,
  name,
  state: 'running' as const,
  since: null,
  restarts: 0,
  memoryBytes: null,
  lastResult: null,
  watched,
  logSourceIds: [],
});

/** What the engine's plan adds for each area: the provider plans every Monitor change, the watcher's included. */
function detailOf(request: MonitorChangeRequest): MonitorChangeDetail {
  switch (request.area) {
    case 'updates':
      return {
        area: 'updates',
        packages: [{ name: 'openssl', from: '1.0', to: '1.1', security: true }],
        refreshedAt: '',
      };
    case 'reboot':
      return { area: 'reboot', stops: [], environments: [], siblings: [], kernel: '6.8.0-50-generic' };
    case 'restart':
      return { area: 'restart', units: [...request.units] };
    case 'monitorWatcher':
      return { area: 'monitorWatcher', action: request.action };
  }
}

describe('upkeep through the engine', () => {
  let store: AppStore;
  let dataDir: string;
  let monitorDb: MonitorStore;
  let serverId: string;
  let upkeep: Upkeep;
  let now: number;
  let boot: (t: number) => BootRead | null;
  let refused: Set<string>;
  let planned: { serverId: string; request: MonitorChangeRequest }[];
  let cancels: string[];
  let ends: Map<string, (job: ServerJob) => void>;
  let refreshed: [string, readonly CheckKind[]][];
  let ended: MonitorReboot[];
  let reboots: MonitorReboot[];
  let reads: string[][];
  let jobs: number;

  const provider: ServerChangeProvider = {
    plan: (id, request) => {
      planned.push({ serverId: id, request });
      if (refused.has(id))
        return Promise.reject(suiteError('INVALID_INPUT', 'No sudo', { data: { reason: 'sudoRequired' } }));
      const at = new Date(now).toISOString();
      const changeSet = {
        changeSetId: `cs_${planned.length}`,
        serverId: id,
        serverName: store.servers.get(id)?.name ?? id,
        request,
        operations: [{ kind: 'command', argv: ['shutdown', '-r', '+1', 'x'], sudo: true, why: 'other' }],
        riskClass: request.area === 'restart' ? 'execute' : 'provision',
        createdAt: at,
        rung: { rung: 'typed', source: 'default', team: null },
        context: { tag: 'production', name: 'web-1' },
        hash: HASH,
        serverReaches: Array.from({ length: 60 }, (_, i) => `mirror${i}.example.com`),
        warnings: [],
        expiresAt: new Date(now + 15 * 60_000).toISOString(),
      } as ServerChangeSet;
      return Promise.resolve({ changeSet, detail: detailOf(request) });
    },
    apply: (_changeSetId, hash) => {
      if (hash !== HASH)
        return Promise.reject(
          suiteError('PREVIEW_REQUIRED', 'Differs', {
            data: { riskClass: 'provision', target: 'web-1', reason: 'mismatch' },
          }),
        );
      jobs += 1;
      return Promise.resolve({ jobId: `job_${jobs}` });
    },
    onJobEnd: (jobId, listener) => {
      ends.set(jobId, listener);
      return () => ends.delete(jobId);
    },
    cancelReboot: (id) => {
      cancels.push(id);
      return Promise.resolve();
    },
  };

  beforeEach(() => {
    now = T0;
    store = createMemoryStore();
    dataDir = mkdtempSync(path.join(tmpdir(), 'suite-monitor-upkeep-'));
    serverId = store.servers.insert(draft('web-1')).id;
    monitorDb = openMonitorStore(dataDir, serverId);
    const { pending, ...rest } = updates({
      needsRestart: { checked: true, services: ['nginx.service', 'cron'] },
    });
    monitorDb.writeUpdates(pending, now);
    monitorDb.setFact('updates', { ...rest, checkedAt: new Date(now).toISOString() }, now);
    monitorDb.writeServices([running('nginx'), running('cron'), running('snapd', false)], now);
    refused = new Set();
    planned = [];
    cancels = [];
    ends = new Map();
    refreshed = [];
    ended = [];
    reboots = [];
    reads = [];
    jobs = 0;
    boot = () => null;
    upkeep = createUpkeep({
      changes: () => provider,
      store,
      events: {
        broadcast: (event, payload) => {
          if (event === 'monitor.reboot.changed') reboots.push((payload as { reboot: MonitorReboot }).reboot);
        },
      },
      logger: { warn: () => undefined },
      now: () => now,
      // A turn of the event loop per wait, so the test can act between them.
      sleep: (ms, signal) =>
        new Promise((resolve, reject) =>
          setImmediate(() => {
            if (signal.aborted) return reject(new Error('aborted'));
            now += ms;
            resolve();
          }),
        ),
      monitorStore: (id) => {
        if (id !== serverId) throw suiteError('NOT_FOUND', `Server ${id} isn't watched`);
        return monitorDb;
      },
      readBoot: (_id, units) => {
        reads.push([...units]);
        return Promise.resolve(boot(now));
      },
      refresh: (id, kinds) => refreshed.push([id, kinds]),
      rebootEnded: (_id, reboot) => ended.push(reboot),
    });
  });
  afterEach(() => {
    upkeep.close();
    monitorDb.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const end = (jobId: string, state: ServerJob['state'] = 'succeeded') =>
    ends.get(jobId)?.({ jobId, state } as ServerJob);
  const states = () => reboots.map((reboot) => reboot.state);

  it('shows the engine’s change set as the plan, and applies it once by its hash', async () => {
    const plan = await upkeep.plan(serverId, { area: 'updates', packages: 'security' }, WINDOW);
    expect(plan).toMatchObject({
      planId: 'cs_1',
      serverId,
      hash: HASH,
      rung: { rung: 'typed' },
      detail: { area: 'updates', packages: [{ name: 'openssl', to: '1.1' }] },
    });
    expect(plan.serverReaches).toHaveLength(50);
    expect(planned).toEqual([{ serverId, request: { area: 'updates', packages: 'security' } }]);

    await expect(
      upkeep.apply('updates', { planId: plan.planId, hash: 'b'.repeat(64) }, WINDOW),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'mismatch' } });
    // Another area's apply, or an unknown plan, is no plan of its own.
    await expect(upkeep.apply('reboot', { planId: plan.planId, hash: HASH }, WINDOW)).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
    expect(await upkeep.apply('updates', { planId: plan.planId, hash: HASH }, WINDOW)).toEqual({
      jobId: 'job_1',
    });
    await expect(upkeep.apply('updates', { planId: plan.planId, hash: HASH }, WINDOW)).rejects.toMatchObject({
      data: { reason: 'missing' },
    });
    // Once the job has ended, the updates are read again: the counts drop.
    expect(refreshed).toEqual([]);
    end('job_1', 'failed');
    expect(refreshed).toEqual([[serverId, ['updates']]]);
  });

  it('plans with another record of the same machine when the watched one has no sudo, never another machine’s', async () => {
    const root = store.servers.insert({ ...draft('web-1 (root)', 'web-1.example.com'), user: 'root' });
    store.servers.insert({ ...draft('db-1'), user: 'root' });
    refused.add(serverId);
    await upkeep.plan(serverId, { area: 'reboot' }, WINDOW);
    expect(planned.map((call) => call.serverId)).toEqual([serverId, root.id]);

    refused.add(root.id);
    await expect(upkeep.plan(serverId, { area: 'reboot' }, WINDOW)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'sudoRequired' },
    });
  });

  it('refuses noApt for a server neither apt nor dnf updates, and a unit needrestart doesn’t list', async () => {
    await expect(
      upkeep.plan(serverId, { area: 'restart', units: ['redis-server.service'] }, WINDOW),
    ).rejects.toMatchObject({ data: { reason: 'unitNotRestartable', serverId } });
    // needrestart lists `cron` and `nginx.service`: both are the services they name.
    const plan = await upkeep.plan(
      serverId,
      { area: 'restart', units: ['cron.service', 'nginx.service'] },
      WINDOW,
    );
    expect(plan.detail).toEqual({ area: 'restart', units: ['cron.service', 'nginx.service'] });
    await upkeep.apply('restart', { planId: plan.planId, hash: HASH }, WINDOW);
    end('job_1');
    expect(refreshed).toEqual([[serverId, ['updates', 'cycle']]]);

    // dnf updates the RHEL family (server observability, item 6): its plan goes to the engine.
    const { pending: dnfPending, ...dnf } = updates({ family: 'dnf' });
    monitorDb.writeUpdates(dnfPending, now);
    monitorDb.setFact('updates', { ...dnf, checkedAt: new Date(now).toISOString() }, now);
    await expect(upkeep.plan(serverId, { area: 'updates', packages: 'all' }, WINDOW)).resolves.toMatchObject({
      serverId,
    });
    const { pending, ...rest } = updates({ family: 'unknown' });
    monitorDb.writeUpdates(pending, now);
    monitorDb.setFact('updates', { ...rest, checkedAt: new Date(now).toISOString() }, now);
    await expect(upkeep.plan(serverId, { area: 'updates', packages: 'all' }, WINDOW)).rejects.toMatchObject({
      data: { reason: 'noApt' },
    });
    // The engine's own refusal of a system it doesn't change reads the same.
    const unsupported = createUpkeep({
      changes: () => ({
        ...provider,
        plan: () =>
          Promise.reject(suiteError('INVALID_INPUT', 'Rocky', { data: { reason: 'unsupportedOs' } })),
      }),
      store,
      events: { broadcast: () => undefined },
      logger: { warn: () => undefined },
      now: () => now,
      sleep: () => Promise.resolve(),
      monitorStore: () => monitorDb,
      readBoot: () => Promise.resolve(null),
      refresh: () => undefined,
      rebootEnded: () => undefined,
    });
    await expect(unsupported.plan(serverId, { area: 'reboot' }, WINDOW)).rejects.toMatchObject({
      data: { reason: 'noApt' },
    });
  });

  it('is NOT_FOUND for a Server it doesn’t watch', async () => {
    await expect(upkeep.plan('srv_other', { area: 'reboot' }, WINDOW)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(() => upkeep.reboot('srv_other')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  describe('a reboot', () => {
    const AT = T0 + 60_000;
    /** Scheduled for `at`, up on boot-1 until it goes down at `down`, back on boot-2 at `back` (null: never). */
    const server =
      (down: number, back: number | null, kernel = '6.8.0-50-generic', cron = 'active', at = AT) =>
      (t: number): BootRead | null =>
        t < down
          ? { bootId: 'boot-1', kernel: '6.8.0-49-generic', scheduled: t < at, units: new Map() }
          : back === null || t < back
            ? null
            : {
                bootId: 'boot-2',
                kernel,
                scheduled: false,
                units: new Map([
                  ['nginx.service', 'active'],
                  ['cron.service', cron],
                ]),
              };

    const reboot = async () => {
      const plan = await upkeep.plan(serverId, { area: 'reboot' }, WINDOW);
      return upkeep.apply('reboot', { planId: plan.planId, hash: HASH }, WINDOW);
    };

    it('is scheduled a minute out, followed down and back, and checked against the kernel and the watched services', async () => {
      boot = server(AT + 5_000, AT + 90_000);
      const { jobId } = await reboot();
      expect(upkeep.reboot(serverId)).toEqual({
        serverId,
        jobId,
        state: 'scheduled',
        at: new Date(AT).toISOString(),
        expectedKernel: '6.8.0-50-generic',
        kernel: null,
        servicesDown: [],
        changedAt: new Date(T0).toISOString(),
      });
      expect(upkeep.rebooting(serverId)).toBe(true);
      // While it is under way, nothing else is planned.
      await expect(
        upkeep.plan(serverId, { area: 'restart', units: ['cron.service'] }, WINDOW),
      ).rejects.toMatchObject({
        data: { reason: 'serverLocked' },
      });
      end(jobId);
      await vi.waitFor(() => expect(ended).toHaveLength(1));
      expect(states()).toEqual(['scheduled', 'goingDown', 'returning', 'verifying', 'done']);
      expect(ended[0]).toMatchObject({ state: 'done', kernel: '6.8.0-50-generic', servicesDown: [] });
      // The watched services running before it: snapd isn't watched.
      expect(reads[0]).toEqual(['cron.service', 'nginx.service']);
      expect(upkeep.rebooting(serverId)).toBe(false);
    });

    it('ends notBack when the Server doesn’t return, checkFailed when it comes back wrong', async () => {
      boot = server(AT + 5_000, null);
      end((await reboot()).jobId);
      await vi.waitFor(() => expect(ended).toHaveLength(1));
      expect(ended[0]).toMatchObject({ state: 'notBack', kernel: null });

      const at = now + 60_000;
      boot = server(at + 5_000, at + 60_000, '6.8.0-49-generic', 'failed', at);
      end((await reboot()).jobId);
      await vi.waitFor(() => expect(ended).toHaveLength(2));
      expect(ended[1]).toMatchObject({
        state: 'checkFailed',
        kernel: '6.8.0-49-generic',
        servicesDown: ['cron.service'],
      });
    });

    it('can be cancelled within its minute, as the record that planned it', async () => {
      const root = store.servers.insert({ ...draft('web-1 (root)', 'web-1.example.com'), user: 'root' });
      refused.add(serverId);
      boot = server(AT + 5_000, AT + 90_000);
      await expect(upkeep.cancelReboot(serverId, WINDOW)).rejects.toMatchObject({
        data: { reason: 'noRebootScheduled' },
      });
      const { jobId } = await reboot();
      await upkeep.cancelReboot(serverId, WINDOW);
      expect(cancels).toEqual([root.id]);
      end(jobId);
      expect(states()).toEqual(['scheduled', 'cancelled']);
      expect(upkeep.rebooting(serverId)).toBe(false);
      await expect(upkeep.cancelReboot(serverId, WINDOW)).rejects.toMatchObject({
        data: { reason: 'noRebootScheduled' },
      });
      expect(ended).toEqual([]);
    });

    it('is cancelled when its job didn’t schedule the shutdown', async () => {
      const { jobId } = await reboot();
      end(jobId, 'failed');
      expect(states()).toEqual(['scheduled', 'cancelled']);
      expect(reads).toEqual([]);
    });

    it('stops following once the Server is forgotten', async () => {
      const down = server(AT + 5_000, null);
      // Unwatched while it is down.
      boot = (t) => {
        if (t >= AT + 30_000) upkeep.forget(serverId);
        return down(t);
      };
      end((await reboot()).jobId);
      await vi.waitFor(() => expect(states()).toEqual(['scheduled', 'goingDown', 'returning']));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(states()).toEqual(['scheduled', 'goingDown', 'returning']);
      expect(ended).toEqual([]);
    });
  });
});
