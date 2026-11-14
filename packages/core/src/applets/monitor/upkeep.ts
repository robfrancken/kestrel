import {
  isSameMachine,
  isSuiteError,
  MONITOR_REBOOT_STOPS_MAX,
  MONITOR_SERVER_REACHES_MAX,
  MONITOR_UNIT_PATTERN,
  suiteError,
  type MonitorChangePlan,
  type MonitorReboot,
  type MonitorRefusal,
  type PreviewRequiredData,
  type RiskClass,
  type Server,
  type ServerMaintenanceRequest,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { PlannedServerChange, ServerChangeProvider } from '#core/servers/changes';
import { waitForReboot, type BootRead } from '#core/servers/reboot';
import type { EventBus, Logger } from '#core/services';
import type { AppStore } from '#core/store/types';
import type { CheckKind } from './scheduler';
import type { MonitorStore } from './store';
import { updatesView } from './views';

// Monitor applet design §4.9 (MON-32–MON-34; WP 16.19): applying updates, rebooting and restarting, through
// {applet.deploy}'s engine over the core's server-changes seam (servers/changes.ts). Each plan is the engine's change
// set, shown as the contract's MonitorChangePlan and approved by its hash at its rung; the engine runs it as one of its
// jobs. A plan is made by a login with root or passwordless sudo: the watched record, else another saved record of the
// same machine. Once updates or a restart have run, the checks they changed run again, so the counts drop. A reboot is
// followed: scheduled, then waited for and checked (servers/reboot.ts), each state broadcast as monitor.reboot.changed,
// and its end handed to the rules, which fire rebootFailed when it didn't come back or came back wrong. While a reboot
// is under way the Server's checks wait, and no other change is planned. Nothing here runs on its own.

/** The most plans kept for their apply; the oldest go first. */
const PLANS_MAX = 100;
const SHUTDOWN_DELAY_MS = 60_000;
/** A reboot under way: nothing else changes the Server, and its checks wait. */
const UNDER_WAY: ReadonlySet<MonitorReboot['state']> = new Set([
  'scheduled',
  'goingDown',
  'returning',
  'verifying',
]);

type Area = ServerMaintenanceRequest['area'];

/** What an apply needs of its plan, kept in core memory until the plan expires. */
interface Planned {
  serverId: string;
  area: Area;
  /** The saved record that planned it, which has root or sudo (a reboot's cancel runs as it too). */
  by: string;
  riskClass: RiskClass;
  target: string;
  expiresAt: number;
  /** A reboot's kernel to come back with. */
  kernel: string | null;
}

interface RebootRun {
  record: MonitorReboot;
  by: string;
  abort: AbortController;
}

export interface UpkeepDeps {
  changes: () => ServerChangeProvider;
  store: Pick<AppStore, 'servers'>;
  events: Pick<EventBus, 'broadcast'>;
  logger: Pick<Logger, 'warn'>;
  now: () => number;
  /** Resolves after `ms`; rejects once `signal` aborts. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The watched Server's monitor.db: NOT_FOUND when it isn't watched. */
  monitorStore: (serverId: string) => MonitorStore;
  /** The Server's boot, read over a new session as its monitor login; null when it can't be reached. */
  readBoot: (serverId: string, units: readonly string[], signal: AbortSignal) => Promise<BootRead | null>;
  /** Runs these checks of the Server again. */
  refresh: (serverId: string, kinds: readonly CheckKind[]) => void;
  /** A reboot ended done, notBack or checkFailed. */
  rebootEnded: (serverId: string, reboot: MonitorReboot) => void;
}

export interface Upkeep {
  /** NOT_FOUND for a Server not watched; INVALID_INPUT with a MONITOR_REFUSALS reason, or the engine's. */
  plan(
    serverId: string,
    request: ServerMaintenanceRequest,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<MonitorChangePlan>;
  /** PREVIEW_REQUIRED `missing` unless `planId` is a plan of this area; then the engine's apply and its job. */
  apply(
    area: Area,
    params: { planId: string; hash: string },
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ jobId: string }>;
  /** INVALID_INPUT `noRebootScheduled` unless the Server's reboot is still scheduled. */
  cancelReboot(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<void>;
  /** The Server's latest reboot, or null. */
  reboot(serverId: string): MonitorReboot | null;
  /** Whether a reboot of the Server is under way. */
  rebooting(serverId: string): boolean;
  /** Stops following the Server's reboot and forgets its plans (unwatched, or its data deleted). */
  forget(serverId: string): void;
  close(): void;
}

function refuse(reason: MonitorRefusal, message: string, serverId: string): never {
  throw suiteError('INVALID_INPUT', message, { data: { reason, serverId } });
}

const reasonOf = (error: unknown): unknown =>
  isSuiteError(error) && typeof error.data === 'object' && error.data !== null
    ? (error.data as { reason?: unknown }).reason
    : undefined;

const stale = (planned: Planned | undefined, planId: string, reason: PreviewRequiredData['reason']) =>
  suiteError(
    'PREVIEW_REQUIRED',
    reason === 'missing' ? 'Review the changes first' : 'The changes are out of date',
    {
      hint: 'Plan the changes again, then apply them.',
      data: {
        riskClass: planned?.riskClass ?? 'provision',
        target: planned?.target ?? planId,
        reason,
      } satisfies PreviewRequiredData,
    },
  );

/** A systemd service's name as needrestart lists it, or as the plan names it. */
const bare = (unit: string): string => unit.replace(/\.service$/, '');
const iso = (ms: number): string => new Date(ms).toISOString();

export function createUpkeep(deps: UpkeepDeps): Upkeep {
  const plans = new Map<string, Planned>();
  const reboots = new Map<string, RebootRun>();

  const serverOf = (serverId: string): Server => {
    const found = deps.store.servers.get(serverId);
    if (!found) throw suiteError('NOT_FOUND', `No Server ${serverId}`);
    return found;
  };
  const rebooting = (serverId: string): boolean => {
    const state = reboots.get(serverId)?.record.state;
    return state !== undefined && UNDER_WAY.has(state);
  };

  function remember(planId: string, planned: Planned): void {
    const now = deps.now();
    for (const [id, kept] of plans) if (kept.expiresAt < now) plans.delete(id);
    while (plans.size >= PLANS_MAX) plans.delete(plans.keys().next().value as string);
    plans.set(planId, planned);
  }

  /**
   * The engine's plan, made by the watched record, else by another saved record of the same machine: the first that
   * isn't refused `sudoRequired`. A system the engine doesn't change is `noApt`.
   */
  async function planBy(
    server: Server,
    request: ServerMaintenanceRequest,
    origin: OriginPort,
    signal: AbortSignal | undefined,
  ): Promise<{ planned: PlannedServerChange; by: string }> {
    const records = [
      server,
      ...deps.store.servers.list().filter((other) => other.id !== server.id && isSameMachine(other, server)),
    ];
    let refused: unknown = null;
    for (const record of records) {
      try {
        return { planned: await deps.changes().plan(record.id, request, origin, signal), by: record.id };
      } catch (error) {
        const reason = reasonOf(error);
        if (reason === 'unsupportedOs')
          refuse(
            'noApt',
            `${server.name} isn’t an Ubuntu or Debian server: change it with its own tools`,
            server.id,
          );
        if (reason !== 'sudoRequired') throw error;
        refused ??= error;
      }
    }
    throw refused;
  }

  /** The watched systemd services running now: those a reboot's check expects back. */
  function watchedUnits(serverId: string): string[] {
    return deps
      .monitorStore(serverId)
      .services()
      .filter(
        (service) =>
          service.kind === 'systemd' &&
          service.watched &&
          service.state === 'running' &&
          MONITOR_UNIT_PATTERN.test(service.id),
      )
      .map((service) => service.id)
      .slice(0, MONITOR_REBOOT_STOPS_MAX);
  }

  function change(
    run: RebootRun,
    patch: Partial<Pick<MonitorReboot, 'state' | 'kernel' | 'servicesDown'>>,
  ): void {
    Object.assign(run.record, patch, { changedAt: iso(deps.now()) });
    deps.events.broadcast('monitor.reboot.changed', { reboot: structuredClone(run.record) });
  }

  /** Waits for the Server to go down and come back, then checks it; each state goes out as it is reached. */
  async function follow(run: RebootRun, units: readonly string[]): Promise<void> {
    const { signal } = run.abort;
    const { serverId } = run.record;
    try {
      const result = await waitForReboot(
        {
          read: () => deps.readBoot(serverId, units, signal),
          sleep: (ms) => deps.sleep(ms, signal),
          now: deps.now,
          onState: (state) => change(run, { state }),
        },
        { at: Date.parse(run.record.at), kernel: run.record.expectedKernel, units },
      );
      if (signal.aborted) return;
      change(run, result);
    } catch (error) {
      if (signal.aborted) return;
      deps.logger.warn('Following a reboot failed', {
        serverId,
        error: error instanceof Error ? error.name : typeof error,
      });
      change(run, { state: 'notBack' });
    }
    if (run.record.state !== 'cancelled') deps.rebootEnded(serverId, structuredClone(run.record));
  }

  /** A reboot's job started: scheduled now, followed once the job has scheduled the shutdown. */
  function scheduled(planned: Planned, jobId: string, units: readonly string[]): void {
    const now = deps.now();
    const run: RebootRun = {
      record: {
        serverId: planned.serverId,
        jobId,
        state: 'scheduled',
        at: iso(now + SHUTDOWN_DELAY_MS),
        expectedKernel: planned.kernel,
        kernel: null,
        servicesDown: [],
        changedAt: iso(now),
      },
      by: planned.by,
      abort: new AbortController(),
    };
    reboots.get(planned.serverId)?.abort.abort();
    reboots.set(planned.serverId, run);
    deps.events.broadcast('monitor.reboot.changed', { reboot: structuredClone(run.record) });
    deps.changes().onJobEnd(jobId, (job) => {
      if (reboots.get(planned.serverId) !== run || run.record.state !== 'scheduled') return;
      // The job didn't schedule the shutdown (a lock, a refusal): no reboot comes.
      if (job.state !== 'succeeded') change(run, { state: 'cancelled' });
      else void follow(run, units);
    });
  }

  return {
    async plan(serverId, request, origin, signal) {
      const store = deps.monitorStore(serverId);
      const server = serverOf(serverId);
      if (rebooting(serverId))
        refuse(
          'serverLocked',
          `A reboot of ${server.name} is under way: changes wait until it is over`,
          serverId,
        );
      const updates = updatesView(store);
      // apt, or dnf on the RHEL family (server observability, item 6).
      if (request.area === 'updates' && updates !== null && updates.family === 'unknown')
        refuse(
          'noApt',
          `${server.name} has neither apt nor dnf: its updates are applied with its own tools`,
          serverId,
        );
      if (request.area === 'restart') {
        const listed = new Set((updates?.needsRestart.services ?? []).map(bare));
        const unit = request.units.find((name) => !listed.has(bare(name)));
        if (unit !== undefined)
          refuse(
            'unitNotRestartable',
            `${unit} isn’t a service needrestart lists on ${server.name}`,
            serverId,
          );
      }
      const { planned, by } = await planBy(server, request, origin, signal);
      const { changeSet, detail } = planned;
      remember(changeSet.changeSetId, {
        serverId,
        area: request.area,
        by,
        riskClass: changeSet.riskClass,
        target: changeSet.serverName,
        expiresAt: Date.parse(changeSet.expiresAt),
        kernel: detail.area === 'reboot' ? detail.kernel : null,
      });
      return {
        planId: changeSet.changeSetId,
        serverId,
        hash: changeSet.hash,
        operations: changeSet.operations,
        warnings: changeSet.warnings,
        rung: changeSet.rung,
        context: changeSet.context,
        serverReaches: changeSet.serverReaches.slice(0, MONITOR_SERVER_REACHES_MAX),
        detail,
        createdAt: changeSet.createdAt,
        expiresAt: changeSet.expiresAt,
      };
    },

    async apply(area, { planId, hash }, origin, signal) {
      const planned = plans.get(planId);
      if (!planned || planned.area !== area) throw stale(planned, planId, 'missing');
      const { serverId } = planned;
      deps.monitorStore(serverId);
      if (rebooting(serverId))
        refuse('serverLocked', `A reboot of ${serverOf(serverId).name} is under way`, serverId);
      const units = area === 'reboot' ? watchedUnits(serverId) : [];
      let started: { jobId: string };
      try {
        started = await deps.changes().apply(planId, hash, origin, signal);
      } catch (error) {
        const reason = reasonOf(error);
        if (reason === 'missing' || reason === 'expired') plans.delete(planId);
        throw error;
      }
      plans.delete(planId);
      if (area === 'reboot') scheduled(planned, started.jobId, units);
      else
        deps
          .changes()
          .onJobEnd(started.jobId, () =>
            deps.refresh(serverId, area === 'updates' ? ['updates'] : ['updates', 'cycle']),
          );
      return started;
    },

    async cancelReboot(serverId, origin, signal) {
      deps.monitorStore(serverId);
      const run = reboots.get(serverId);
      if (run?.record.state !== 'scheduled')
        refuse('noRebootScheduled', `No reboot of ${serverOf(serverId).name} is waiting to start`, serverId);
      await deps.changes().cancelReboot(run.by, origin, signal);
      if (reboots.get(serverId) !== run || run.record.state !== 'scheduled') return;
      run.abort.abort();
      change(run, { state: 'cancelled' });
    },

    reboot(serverId) {
      deps.monitorStore(serverId);
      const run = reboots.get(serverId);
      return run ? structuredClone(run.record) : null;
    },

    rebooting,

    forget(serverId) {
      reboots.get(serverId)?.abort.abort();
      reboots.delete(serverId);
      for (const [planId, planned] of plans) if (planned.serverId === serverId) plans.delete(planId);
    },

    close() {
      for (const run of reboots.values()) run.abort.abort();
      reboots.clear();
      plans.clear();
    },
  };
}
