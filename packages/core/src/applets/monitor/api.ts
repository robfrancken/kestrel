import { createHash } from 'node:crypto';

import {
  isSameMachine,
  MONITOR_INVENTORY_PAGE_MAX,
  suiteError,
  type CORE_METHODS,
  type MonitorErrorGroupSummary,
  type MonitorErrorSort,
  type MonitorLogEntry,
  type MonitorLogSource,
  type MonitorRefusal,
  type ParsedParamsOf,
  type ResultOf,
  type ServerMaintenanceRequest,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { readProjectRuntimes } from '#core/eol';
import { addedSource } from './checks';
import { decodeCursor, encodeCursor, isRecord } from './cursor';
import { parseSiteStates, parseSiteTargets, siteP95, siteViews } from './sites';
import { placeKey } from './vulns/findings';
import type { MonitorInternals } from './service';
import { parseMonitorGroupId, parseMonitorScanId, timeMs, type StoredLogSource } from './store';
import { certificatesView, eolView, hardeningView, projectEolView, serverDetail, updatesView } from './views';

// Monitor applet design §4.13: the operations behind the monitor.* handlers. Unwatched or unknown ids are NOT_FOUND;
// refusals are INVALID_INPUT with a data.reason from MONITOR_REFUSALS. Pages carry an opaque cursor: the last row's
// sort key, base64url JSON, checked when it comes back.

type Methods = typeof CORE_METHODS;
type Params<M extends keyof Methods> = ParsedParamsOf<Methods, M>;
type Result<M extends keyof Methods> = ResultOf<Methods, M>;

const LOG_PAGE = 100;
const ERROR_PAGE = 50;
const ALERT_PAGE = 100;

const refuse = (reason: MonitorRefusal, message: string, serverId?: string): never => {
  throw suiteError('INVALID_INPUT', message, {
    data: serverId === undefined ? { reason } : { reason, serverId },
  });
};

const isLogCursor = (v: unknown): v is { at: number; id: number } =>
  isRecord(v) && typeof v['at'] === 'number' && typeof v['id'] === 'number';
const isErrorCursor = (v: unknown): v is { value: number; groupId: string } =>
  isRecord(v) && typeof v['value'] === 'number' && typeof v['groupId'] === 'string';
const isAlertCursor = (v: unknown): v is { openedAt: string; alertId: string } =>
  isRecord(v) && typeof v['openedAt'] === 'string' && typeof v['alertId'] === 'string';
const isInventoryCursor = (v: unknown): v is { id: number } => isRecord(v) && Number.isSafeInteger(v['id']);

const sortValue = (group: MonitorErrorGroupSummary, sort: MonitorErrorSort): number =>
  sort === 'count' ? group.count : Date.parse(sort === 'lastSeen' ? group.lastSeen : group.firstSeen);

/** Error groups in `sort`'s order, as monitor.errors.list pages them: the larger value first, then the larger id. */
export const errorOrder =
  (sort: MonitorErrorSort) =>
  (a: MonitorErrorGroupSummary, b: MonitorErrorGroupSummary): number =>
    sortValue(b, sort) - sortValue(a, sort) || (a.groupId < b.groupId ? 1 : -1);

/** The cursor of the log page that goes on after `last`. */
export const logCursor = (last: MonitorLogEntry): string =>
  encodeCursor({ at: Date.parse(last.at), id: Number(last.id) });

const sourceView = (source: StoredLogSource, disabled: readonly string[]): MonitorLogSource => ({
  id: source.id,
  kind: source.kind,
  origin: source.origin,
  label: source.label,
  locator: source.locator,
  enabled: !disabled.includes(source.id),
  root: source.root,
  available: source.available,
  reason: source.reason,
  lastReadAt: source.lastReadAt,
  skippedBytes: source.skippedBytes,
  maskedBy: source.maskedBy,
});

export function monitorApi(m: MonitorInternals) {
  const { store } = m.deps;
  const now = () => m.deps.now();

  return {
    list(): Result<'monitor.servers.list'> {
      const watching = new Set([...m.watched.keys()]);
      const watched = [...watching].map((id) => m.view(id));
      const servers = store.servers.list();
      const available = servers
        .filter((s) => !watching.has(s.id))
        .map((s) => ({
          serverId: s.id,
          name: s.name,
          host: s.host,
          sameMachineAs: servers.find((o) => watching.has(o.id) && isSameMachine(o, s))?.id ?? null,
        }));
      return { watched, available };
    },
    watch(
      { serverId }: Params<'monitor.servers.watch'>,
      origin: OriginPort,
    ): Result<'monitor.servers.watch'> {
      m.watch(serverId, origin);
      return m.view(serverId);
    },
    unwatch({ serverId, deleteData }: Params<'monitor.servers.unwatch'>): void {
      m.unwatch(serverId, deleteData);
    },
    setLogin({ serverId, loginServerId }: Params<'monitor.servers.setLogin'>, origin: OriginPort) {
      const target = m.server(serverId);
      const login = m.server(loginServerId);
      if (login.id !== target.id && !isSameMachine(login, target))
        refuse('otherMachine', `${login.name} isn’t the same machine as ${target.name}`);
      m.setPrefs(serverId, (prefs) => ({
        ...prefs,
        loginServerId: login.id === target.id ? null : login.id,
      }));
      const rt = m.runtime(serverId);
      void rt.session?.close().catch(() => undefined);
      rt.session = null;
      rt.access = null;
      m.ask(serverId, origin, ['access', 'cycle']);
      return m.view(serverId);
    },
    /** monitor.updates.plan, monitor.reboot.plan and monitor.restart.plan (§4.9, upkeep.ts). */
    planChange(
      serverId: string,
      request: ServerMaintenanceRequest,
      origin: OriginPort,
      signal: AbortSignal,
    ): Promise<Result<'monitor.updates.plan'>> {
      return m.upkeep.plan(serverId, request, origin, signal);
    },
    /** monitor.updates.apply, monitor.reboot.apply and monitor.restart.apply: a plan of that area only. */
    applyChange(
      area: ServerMaintenanceRequest['area'],
      params: Params<'monitor.updates.apply'>,
      origin: OriginPort,
      signal: AbortSignal,
    ): Promise<Result<'monitor.updates.apply'>> {
      return m.upkeep.apply(area, params, origin, signal);
    },
    cancelReboot({ serverId }: Params<'monitor.reboot.cancel'>, origin: OriginPort, signal: AbortSignal) {
      return m.upkeep.cancelReboot(serverId, origin, signal);
    },
    reboot({ serverId }: Params<'monitor.reboot.get'>): Result<'monitor.reboot.get'> {
      return m.upkeep.reboot(serverId);
    },
    sites({ serverId }: Params<'monitor.sites.list'>): Result<'monitor.sites.list'> {
      const { store: scans } = m.runtime(serverId);
      const rules = store.settings.get()['monitor.rules'];
      const targets = parseSiteTargets(scans.fact('siteTargets')?.value);
      const states = parseSiteStates(scans.fact('siteStates')?.value);
      const p95 = (key: string) => siteP95(scans, key, now(), rules.siteSlow.minutes);
      return { sites: siteViews(targets, states, p95, rules) };
    },
    get({ serverId }: Params<'monitor.servers.get'>): Result<'monitor.servers.get'> {
      return serverDetail(m.view(serverId), m.runtime(serverId).store, now());
    },
    focus({ serverId }: Params<'monitor.servers.focus'>, origin: OriginPort, on: boolean): void {
      m.setFocus(serverId, origin, on);
    },
    mute({ serverId, until }: Params<'monitor.servers.mute'>): void {
      m.runtime(serverId);
      if (until !== null && until !== 'forever') timeMs(until);
      store.monitorServers.setMuted(serverId, until);
      m.runtime(serverId).serverEvents.push(null);
    },
    deleteData({ serverId }: Params<'monitor.servers.deleteData'>): void {
      m.deleteData(serverId);
    },
    check({ serverId, checks }: Params<'monitor.servers.check'>, origin: OriginPort): void {
      m.ask(serverId, origin, checks);
    },
    series(params: Params<'monitor.health.series'>): Result<'monitor.health.series'> {
      const from = timeMs(params.from);
      const to = timeMs(params.to);
      if (to <= from) refuse('invalidRange', 'The range ends before it starts');
      const query = {
        metrics: params.metrics,
        from: Math.floor(from / 1000),
        to: Math.ceil(to / 1000),
        maxPoints: params.maxPoints,
      };
      return {
        serverId: params.serverId,
        ...m.runtime(params.serverId).store.series(query, Math.floor(now() / 1000)),
      };
    },
    services({ serverId }: Params<'monitor.services.list'>): Result<'monitor.services.list'> {
      const pinned = new Set(m.prefs(serverId).pinnedUnits);
      return m
        .runtime(serverId)
        .store.services()
        .map((s) => ({
          id: s.id,
          kind: s.kind,
          name: s.name,
          state: s.state,
          since: s.since,
          restarts: s.restarts,
          memoryBytes: s.memoryBytes,
          lastResult: s.lastResult,
          pinned: pinned.has(s.id),
          watched: s.watched,
          logSourceIds: s.logSourceIds,
        }));
    },
    pin({ serverId, unit, pinned }: Params<'monitor.services.pin'>): void {
      m.setPrefs(serverId, (prefs) => ({
        ...prefs,
        pinnedUnits: pinned
          ? [...new Set([...prefs.pinnedUnits, unit])]
          : prefs.pinnedUnits.filter((u) => u !== unit),
      }));
    },
    sources({ serverId }: Params<'monitor.logs.sources'>): Result<'monitor.logs.sources'> {
      const { disabledSources } = m.prefs(serverId);
      return m
        .runtime(serverId)
        .store.sources()
        .map((s) => sourceView(s, disabledSources));
    },
    setSource({ serverId, sourceId, enabled }: Params<'monitor.logs.setSource'>): void {
      if (
        !m
          .runtime(serverId)
          .store.sources()
          .some((s) => s.id === sourceId)
      )
        throw suiteError('NOT_FOUND', `No log source ${sourceId}`);
      m.setPrefs(serverId, (prefs) => ({
        ...prefs,
        disabledSources: enabled
          ? prefs.disabledSources.filter((id) => id !== sourceId)
          : [...new Set([...prefs.disabledSources, sourceId])],
      }));
    },
    addSource({ serverId, path, kind }: Params<'monitor.logs.addSource'>): Result<'monitor.logs.addSource'> {
      const id = `file-${createHash('sha256').update(path).digest('hex').slice(0, 16)}`;
      const added = { id, path, kind };
      m.setPrefs(serverId, (prefs) => ({
        ...prefs,
        addedSources: [...prefs.addedSources.filter((s) => s.id !== id), added],
      }));
      const store = m.runtime(serverId).store;
      store.putSource(addedSource(added));
      const source = store.sources().find((s) => s.id === id);
      if (!source) throw suiteError('INTERNAL', 'The added source wasn’t stored');
      return sourceView(source, m.prefs(serverId).disabledSources);
    },
    removeSource({ serverId, sourceId }: Params<'monitor.logs.removeSource'>): void {
      const prefs = m.prefs(serverId);
      if (!prefs.addedSources.some((s) => s.id === sourceId)) {
        if (
          m
            .runtime(serverId)
            .store.sources()
            .some((s) => s.id === sourceId)
        )
          refuse('notRemovable', 'Only a source you added can be removed; turn this one off instead');
        throw suiteError('NOT_FOUND', `No log source ${sourceId}`);
      }
      m.setPrefs(serverId, (next) => ({
        ...next,
        addedSources: next.addedSources.filter((s) => s.id !== sourceId),
        disabledSources: next.disabledSources.filter((id) => id !== sourceId),
      }));
      m.runtime(serverId).store.removeSource(sourceId);
    },
    search({
      serverId,
      filter,
      cursor,
      limit,
    }: Params<'monitor.logs.search'>): Result<'monitor.logs.search'> {
      const before = decodeCursor(cursor, isLogCursor);
      const page = m.runtime(serverId).store.search(filter, limit ?? LOG_PAGE, before);
      const last = page.entries.at(-1);
      return {
        entries: page.entries,
        nextCursor: page.more && last ? logCursor(last) : null,
      };
    },
    live({ serverId, on }: Params<'monitor.logs.live'>, origin: OriginPort): void {
      m.setLive(serverId, origin, on);
    },
    errors({
      serverId,
      status,
      sort = 'lastSeen',
      cursor,
    }: Params<'monitor.errors.list'>): Result<'monitor.errors.list'> {
      const before = decodeCursor(cursor, isErrorCursor);
      const runtimes = serverId === undefined ? [...m.watched.values()] : [m.runtime(serverId)];
      let more = false;
      const groups = runtimes.flatMap((rt) => {
        const page = rt.store.errorGroups({ status, sort, limit: ERROR_PAGE, before }, now());
        more ||= page.more;
        return page.groups;
      });
      groups.sort(errorOrder(sort));
      const page = groups.slice(0, ERROR_PAGE);
      const last = page.at(-1);
      more ||= groups.length > ERROR_PAGE;
      return {
        groups: page,
        nextCursor:
          more && last ? encodeCursor({ value: sortValue(last, sort), groupId: last.groupId }) : null,
      };
    },
    errorGroup({ groupId }: Params<'monitor.errors.get'>): Result<'monitor.errors.get'> {
      const parsed = parseMonitorGroupId(groupId);
      const group = parsed ? m.watched.get(parsed.serverId)?.store.errorGroup(parsed.key, now()) : null;
      if (!group) throw suiteError('NOT_FOUND', `No error group ${groupId}`);
      return group;
    },
    setErrorStatus({ groupId, status }: Params<'monitor.errors.setStatus'>): void {
      const parsed = parseMonitorGroupId(groupId);
      const rt = parsed ? m.watched.get(parsed.serverId) : undefined;
      if (!parsed || !rt?.store.setErrorStatus(parsed.key, status))
        throw suiteError('NOT_FOUND', `No error group ${groupId}`);
      rt.errorEvents.push(null);
    },
    updates({ serverId }: Params<'monitor.updates.get'>): Result<'monitor.updates.get'> {
      const updates = updatesView(m.runtime(serverId).store);
      if (!updates) throw suiteError('NOT_FOUND', 'Updates weren’t checked yet');
      return updates;
    },
    async eol(target: Params<'monitor.eol.list'>): Promise<Result<'monitor.eol.list'>> {
      // A Project: the runtimes its own files ask for, read in its folder, and Laravel from its last scan.
      if (!('serverId' in target)) {
        const scans = m.scans(target);
        const [runtimes, data] = await Promise.all([
          readProjectRuntimes(m.deps.projectRoot(target.projectId)),
          m.deps.eol.feed.ready(),
        ]);
        return projectEolView(target.projectId, runtimes, scans, data, now());
      }
      m.runtime(target.serverId);
      const data = await m.deps.eol.feed.ready();
      const list = eolView(m.runtime(target.serverId).store, data, now());
      if (!list) throw suiteError('NOT_FOUND', 'Versions weren’t read yet');
      return list;
    },
    hardening({ serverId }: Params<'monitor.hardening.list'>): Result<'monitor.hardening.list'> {
      return hardeningView(m.runtime(serverId).store);
    },
    certificates({ serverId }: Params<'monitor.certificates.list'>): Result<'monitor.certificates.list'> {
      return certificatesView(m.runtime(serverId).store);
    },
    alerts({ serverId, state, cursor }: Params<'monitor.alerts.list'>): Result<'monitor.alerts.list'> {
      if (serverId !== undefined) m.runtime(serverId);
      const before = decodeCursor(cursor, isAlertCursor);
      const page = store.monitorAlerts.list({ serverId, state, limit: ALERT_PAGE, before });
      const last = page.alerts.at(-1);
      return {
        alerts: page.alerts.map((alert) => m.alertView(alert)),
        nextCursor:
          page.more && last ? encodeCursor({ openedAt: last.openedAt, alertId: last.alertId }) : null,
      };
    },
    snooze({ alertId, until }: Params<'monitor.alerts.snooze'>): void {
      const alert = store.monitorAlerts.get(alertId);
      if (!alert || !m.watched.has(alert.serverId)) throw suiteError('NOT_FOUND', `No alert ${alertId}`);
      if (timeMs(until) <= now()) refuse('invalidRange', 'A snooze ends in the future');
      m.alerts.snooze(alertId, until);
    },
    setRule({ serverId, ruleId, enabled }: Params<'monitor.rules.setForServer'>): void {
      m.setPrefs(serverId, (prefs) => ({ ...prefs, rules: { ...prefs.rules, [ruleId]: enabled } }));
    },
    // Phase 2 (WP 16.10): scans and the inventory, of a watched Server or a local Project.
    runScan(target: Params<'monitor.scans.run'>): Result<'monitor.scans.run'> {
      return { scanId: m.scan(target, 'manual') };
    },
    scan({ scanId }: Params<'monitor.scans.get'>): Result<'monitor.scans.get'> {
      const target = parseMonitorScanId(scanId);
      const scan = target === null ? null : m.scans(target)?.scan(scanId);
      if (!scan) throw suiteError('NOT_FOUND', `No scan ${scanId}`);
      return scan;
    },
    scans(target: Params<'monitor.scans.list'>): Result<'monitor.scans.list'> {
      return { scans: m.scans(target)?.scans() ?? [] };
    },
    async inventory({
      scope,
      query,
      check,
      cursor,
      ...target
    }: Params<'monitor.inventory.list'>): Promise<Result<'monitor.inventory.list'>> {
      const scans = m.scans(target);
      const after = decodeCursor(cursor, isInventoryCursor);
      const page = scans?.inventory({
        scope,
        query,
        check,
        after: after?.id,
        limit: MONITOR_INVENTORY_PAGE_MAX,
      }) ?? { items: [], after: null };
      // Each package's open findings (WP 16.11), ignored ones left out.
      const findings =
        page.items.length === 0 ? new Map<string, number>() : await m.deps.vulns.findingsByPackage(target);
      return {
        items: page.items.map((item) => ({
          ...item,
          findings: findings.get(placeKey(item.package, item.location)) ?? 0,
        })),
        nextCursor: page.after === null ? null : encodeCursor({ id: page.after }),
      };
    },
  };
}

export type MonitorApi = ReturnType<typeof monitorApi>;
