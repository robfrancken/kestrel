import { brand } from '@suite/brand';
import {
  formatDeepLink,
  type MonitorAlert,
  type MonitorCheckKind,
  type MonitorErrorGroup,
  type MonitorLogEntry,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { postNotification } from '#mock-core/runtime/notifications';
import { hashString, pick, seededRng, type Rng } from '#mock-core/runtime/random';
import type { MockState } from '#mock-core/runtime/state';
import type { AlertDef, LineDef, Machine } from './machines';
import { iso, latestAt, sampleAt } from './series';
import { later, monitorStore, nextId, type MonitorStore, type Watched, type WatchedRead } from './store';
import { accessOf, groupSummary, loginOf, monitoredServer, sourceFor } from './views';

// The monitor mock's checks and events (monitor applet design §4.3, §4.13): a first check reads the fake machine, Check
// now reads it again, and while the mock runs a background cycle keeps the numbers moving and the logs growing. A
// window that focuses a server gets a sample every SAMPLE_MS; one that follows its logs gets new lines every LINES_MS.
// server.changed goes out at most once a second per server and errors.changed once every 5 seconds, as the core's do.

export const FIRST_CHECK_MS = 2500;
export const CHECK_MS = 700;
export const SAMPLE_MS = 5000;
export const LINES_MS = 3000;
export const CYCLE_MS = 15_000;
const SERVER_EVERY_MS = 1000;
const ERRORS_EVERY_MS = 5000;
/** Lines kept per server, newest first. */
const ENTRIES_KEPT = 5000;
/** The release the app sources were written by (Phase 2 marks deploys). */
const RELEASE = 'e5e7219';
const APP_SOURCES = new Set(['laravel', 'shop-queue', 'shop-reverb']);

const minutes = (n: number): number => n * 60_000;

/** What the machine holds at `now`, read through the server's login: everything but the alerts. */
export function readMachine(mock: MockState, watched: Watched, now: number): WatchedRead {
  const store = monitorStore(mock);
  const { machine } = watched;
  const ago = (n: number): string => iso(now - minutes(n));
  const access = accessOf(machine, loginOf(mock, watched));
  const sources = machine.sources.map((def) => sourceFor(def, access, ago(0)));
  const groups = new Map<string, MonitorErrorGroup>();
  const groupKeys = new Map<string, string>();
  for (const def of machine.groups) {
    const groupId = nextId(store, 'grp');
    groupKeys.set(def.key, groupId);
    groups.set(groupId, {
      groupId,
      serverId: watched.serverId,
      kind: def.kind,
      level: 4,
      title: def.title,
      culprit: def.culprit,
      count: def.count,
      hourly: [...def.hourly],
      firstSeen: ago(def.firstSeen),
      lastSeen: ago(def.lastSeen),
      status: def.status,
      regressedAt: def.regressed === null ? null : ago(def.regressed),
      firstRelease: def.firstRelease,
      lastRelease: def.lastRelease,
      sample: { at: ago(def.lastSeen), sourceId: def.sourceId, message: def.message, detail: def.detail },
    });
  }
  const read: WatchedRead = {
    bootedAt: now - minutes(machine.bootedDaysAgo * 24 * 60),
    latest: latestAt(machine, now),
    services: machine.services(ago),
    sources,
    entries: [],
    groups,
    groupKeys,
    updates: machine.updates(ago),
  };
  read.entries = history(store, machine, watched.serverId, read, now);
  return read;
}

/** A day of lines: a line every few minutes, each group's latest error, and the board's newest lines. */
function history(store: MonitorStore, machine: Machine, serverId: string, read: WatchedRead, now: number) {
  const rng = seededRng(hashString(serverId));
  const readable = new Set(read.sources.filter((source) => source.available).map((source) => source.id));
  const lines = machine.lines.filter((line) => readable.has(line.sourceId));
  const timed: { at: number; line: LineDef }[] = [];
  if (lines.length > 0)
    for (let at = now - minutes(24 * 60); at < now - minutes(2); at += minutes(4 + Math.floor(rng() * 10)))
      timed.push({ at, line: weighted(rng, lines) });
  for (const def of machine.groups)
    if (def.lastSeen < 24 * 60 && readable.has(def.sourceId))
      timed.push({
        at: now - minutes(def.lastSeen),
        line: {
          sourceId: def.sourceId,
          level: 4,
          message: lineOf(def),
          detail: def.detail ?? undefined,
          group: def.key,
          weight: 0,
        },
      });
  for (const line of machine.recent)
    if (readable.has(line.sourceId)) timed.push({ at: now - line.secondsAgo * 1000, line });
  return timed.sort((a, b) => b.at - a.at).map(({ at, line }) => entryOf(store, read, line, at));
}

/** A group's error as its log line has it: the exception's class before the message, as Laravel writes it. */
function lineOf(def: Machine['groups'][number]): string {
  const thrown = /^(\w+(?:Exception|Error)): /.exec(def.title)?.[1];
  return thrown === undefined ? def.message : `${thrown}: ${def.message}`;
}

function weighted(rng: Rng, lines: readonly LineDef[]): LineDef {
  const total = lines.reduce((sum, line) => sum + line.weight, 0);
  let left = rng() * total;
  for (const line of lines) {
    left -= line.weight;
    if (left < 0) return line;
  }
  return pick(rng, lines);
}

function entryOf(store: MonitorStore, read: WatchedRead, line: LineDef, at: number): MonitorLogEntry {
  return {
    id: nextId(store, 'log'),
    at: iso(at),
    approx: false,
    sourceId: line.sourceId,
    level: line.level,
    message: line.message,
    detail: line.detail ?? null,
    groupId: line.group === undefined ? null : (read.groupKeys.get(line.group) ?? null),
    release: APP_SOURCES.has(line.sourceId) ? RELEASE : null,
  };
}

/** The machine's alerts, opened as the rules opened them; `fresh` opens the firing ones now (a first check). */
export function openAlerts(
  mock: MockState,
  watched: Watched,
  defs: readonly AlertDef[],
  now: number,
  fresh: boolean,
) {
  const store = monitorStore(mock);
  const opened: MonitorAlert[] = [];
  for (const def of defs) {
    if (fresh && def.state !== 'firing') continue;
    const openedAt = fresh ? now : now - minutes(def.opened);
    const changedAt = fresh ? now : now - minutes(def.changed);
    const alert: MonitorAlert = {
      alertId: nextId(store, 'alr'),
      serverId: watched.serverId,
      ruleId: def.ruleId,
      subject: def.subject,
      severity: def.severity,
      state: def.state,
      title: def.title,
      body: def.body,
      openedAt: iso(openedAt),
      changedAt: iso(changedAt),
      resolvedAt: def.state === 'resolved' ? iso(changedAt) : null,
      snoozedUntil: null,
      muted: isMuted(watched, now),
      sentByWatcher: null,
    };
    store.alerts.set(alert.alertId, alert);
    opened.push(alert);
  }
  return opened;
}

export const isMuted = (watched: Watched, now: number): boolean =>
  watched.mutedUntil === 'forever' || (watched.mutedUntil !== null && Date.parse(watched.mutedUntil) > now);

/** Sends `send` now, or once the throttle's window has passed; calls inside the window collapse into one. */
function throttled(mock: MockState, key: string, everyMs: number, send: () => void): void {
  const store = monitorStore(mock);
  const now = Date.now();
  const last = store.sentAt.get(key) ?? 0;
  if (now - last >= everyMs) {
    store.sentAt.set(key, now);
    send();
    return;
  }
  if (store.trailing.has(key)) return;
  store.trailing.add(key);
  later(store, everyMs - (now - last), () => {
    store.trailing.delete(key);
    store.sentAt.set(key, Date.now());
    send();
  });
}

/** monitor.server.changed for this server, at most once a second; the record is read when it goes out. */
export function serverChanged(mock: MockState, serverId: string): void {
  throttled(mock, `server:${serverId}`, SERVER_EVERY_MS, () => {
    const watched = monitorStore(mock).watched.get(serverId);
    const server = mock.savedServers.get(serverId);
    if (watched && server)
      mock.events.broadcast('monitor.server.changed', { server: monitoredServer(mock, watched, server) });
  });
}

const changedGroups = new WeakMap<MockState, Map<string, Set<string>>>();

/** monitor.errors.changed for these groups, at most once every 5 seconds per server. */
export function errorsChanged(mock: MockState, serverId: string, groupIds: Iterable<string>): void {
  let pending = changedGroups.get(mock);
  if (!pending) {
    pending = new Map();
    changedGroups.set(mock, pending);
  }
  const ids = pending.get(serverId) ?? new Set<string>();
  for (const id of groupIds) ids.add(id);
  pending.set(serverId, ids);
  const waiting = pending;
  throttled(mock, `errors:${serverId}`, ERRORS_EVERY_MS, () => {
    const read = monitorStore(mock).watched.get(serverId)?.read;
    const ids = waiting.get(serverId) ?? new Set<string>();
    waiting.delete(serverId);
    const groups = [...ids].flatMap((id) => {
      const group = read?.groups.get(id);
      return group ? [groupSummary(group)] : [];
    });
    if (groups.length > 0)
      mock.events.broadcast('monitor.errors.changed', { serverId, groups: groups.slice(0, 50) });
  });
}

export function alertChanged(mock: MockState, alert: MonitorAlert): void {
  mock.events.broadcast('monitor.alert.changed', { alert: structuredClone(alert) });
}

/** The server writes `count` new lines now: stored, joined to their groups, and sent to the windows that follow. */
export function writeLines(mock: MockState, watched: Watched, count: number): MonitorLogEntry[] {
  const read = watched.read;
  if (!read) return [];
  const store = monitorStore(mock);
  const readable = new Set(read.sources.filter((s) => s.available && s.enabled).map((s) => s.id));
  const lines = watched.machine.lines.filter((line) => readable.has(line.sourceId));
  if (lines.length === 0) return [];
  const now = mock.now().getTime();
  const entries: MonitorLogEntry[] = [];
  const touched = new Set<string>();
  for (let i = 0; i < count; i++) {
    const line = weighted(mock.rng, lines);
    if (line.group !== undefined) groupFor(store, watched, line.group, iso(now));
    const entry = entryOf(store, read, line, now - (count - 1 - i) * 150);
    entries.unshift(entry);
    if (entry.groupId === null) continue;
    const group = read.groups.get(entry.groupId);
    if (!group) continue;
    group.count += 1;
    group.hourly[group.hourly.length - 1] = (group.hourly.at(-1) ?? 0) + 1;
    group.lastSeen = entry.at;
    group.lastRelease = entry.release;
    group.sample = { at: entry.at, sourceId: entry.sourceId, message: entry.message, detail: entry.detail };
    // A resolved group that recurs is regressed (MON-12); an ignored one stays ignored.
    if (group.status === 'resolved') {
      group.status = 'open';
      group.regressedAt = entry.at;
    }
    touched.add(group.groupId);
  }
  read.entries = [...entries, ...read.entries].slice(0, ENTRIES_KEPT);
  for (const source of read.sources) if (readable.has(source.id)) source.lastReadAt = iso(now);
  const following = store.live.get(watched.serverId);
  for (const origin of following?.values() ?? [])
    mock.events.toOrigin(origin, 'monitor.logs.appended', {
      serverId: watched.serverId,
      entries,
      dropped: 0,
    });
  if (touched.size > 0) {
    errorsChanged(mock, watched.serverId, touched);
    serverChanged(mock, watched.serverId);
  }
  return entries;
}

/** The group a machine's error joins here; after Delete data it starts again from its first new line. */
function groupFor(store: MonitorStore, watched: Watched, key: string, at: string): void {
  const read = watched.read!;
  if (read.groupKeys.has(key)) return;
  const def = watched.machine.groups.find((group) => group.key === key);
  if (!def) return;
  const groupId = nextId(store, 'grp');
  read.groupKeys.set(key, groupId);
  read.groups.set(groupId, {
    groupId,
    serverId: watched.serverId,
    kind: def.kind,
    level: 4,
    title: def.title,
    culprit: def.culprit,
    count: 0,
    hourly: Array<number>(24).fill(0),
    firstSeen: at,
    lastSeen: at,
    status: 'open',
    regressedAt: null,
    firstRelease: def.firstRelease,
    lastRelease: def.lastRelease,
    sample: { at, sourceId: def.sourceId, message: def.message, detail: def.detail },
  });
}

/** Whether checks can read the server now: not before its first check, nor while it needs the user. */
const readable = (watched: Watched): boolean => watched.read !== null && watched.status === null;

/** The background cycle (§4.3): every CYCLE_MS while anything is watched, each server's numbers and logs move on. */
export function ensureCycle(mock: MockState): void {
  const store = monitorStore(mock);
  if (store.cycling || store.watched.size === 0) return;
  store.cycling = true;
  const tick = (): void => {
    if (store.watched.size === 0) {
      store.cycling = false;
      return;
    }
    const now = mock.now().getTime();
    for (const watched of store.watched.values()) {
      if (!readable(watched)) continue;
      watched.read!.latest = latestAt(watched.machine, now);
      watched.lastCheckedAt = iso(now);
      writeLines(mock, watched, 1 + Math.floor(mock.rng() * 2));
      serverChanged(mock, watched.serverId);
    }
    later(store, CYCLE_MS, tick);
  };
  later(store, CYCLE_MS, tick);
}

/** A window focuses the server: a sample now, then every SAMPLE_MS while any window does. */
export function focus(mock: MockState, serverId: string, origin: OriginPort, on: boolean): void {
  const store = monitorStore(mock);
  const windows = store.focus.get(serverId) ?? new Map<string, OriginPort>();
  if (on) windows.set(origin.id, origin);
  else windows.delete(origin.id);
  store.focus.set(serverId, windows);
  if (!on || store.sampling.has(serverId)) return;
  store.sampling.add(serverId);
  const sample = (): void => {
    const watched = store.watched.get(serverId);
    const focusing = store.focus.get(serverId);
    if (!watched || !focusing || focusing.size === 0) {
      store.sampling.delete(serverId);
      return;
    }
    if (readable(watched)) {
      const at = mock.now().getTime();
      watched.read!.latest = latestAt(watched.machine, at);
      const values = sampleAt(watched.machine, at);
      for (const origin of focusing.values())
        mock.events.toOrigin(origin, 'monitor.health.sample', { serverId, at: iso(at), values });
      serverChanged(mock, serverId);
    }
    later(store, SAMPLE_MS, sample);
  };
  later(store, 200, sample);
}

/** A window follows the server's logs: new lines every LINES_MS while any window does. */
export function follow(mock: MockState, serverId: string, origin: OriginPort, on: boolean): void {
  const store = monitorStore(mock);
  const windows = store.live.get(serverId) ?? new Map<string, OriginPort>();
  if (on) windows.set(origin.id, origin);
  else windows.delete(origin.id);
  store.live.set(serverId, windows);
  if (!on || store.logging.has(serverId)) return;
  store.logging.add(serverId);
  const write = (): void => {
    const watched = store.watched.get(serverId);
    const following = store.live.get(serverId);
    if (!watched || !following || following.size === 0) {
      store.logging.delete(serverId);
      return;
    }
    if (readable(watched)) writeLines(mock, watched, 1 + Math.floor(mock.rng() * 3));
    later(store, LINES_MS, write);
  };
  later(store, 1000, write);
}

/**
 * A server's first check (MON-2): `checking` until it has read the machine, then its data, its firing alerts opened
 * now and a notification that says what it found.
 */
export function firstCheck(mock: MockState, watched: Watched, delayMs = FIRST_CHECK_MS): void {
  const store = monitorStore(mock);
  watched.status = 'checking';
  later(store, delayMs, () => {
    if (store.watched.get(watched.serverId) !== watched) return;
    const now = mock.now().getTime();
    watched.read = readMachine(mock, watched, now);
    watched.status = null;
    watched.lastCheckedAt = iso(now);
    watched.lastError = null;
    const opened = openAlerts(mock, watched, watched.machine.alerts, now, true);
    for (const alert of opened) alertChanged(mock, alert);
    serverChanged(mock, watched.serverId);
    ensureCycle(mock);
    notifyFirstCheck(mock, watched, opened);
  });
}

/** "web-1 · The first check found 3 things to look at", which opens the server's page. */
function notifyFirstCheck(mock: MockState, watched: Watched, opened: readonly MonitorAlert[]): void {
  const server = mock.savedServers.get(watched.serverId);
  if (!server || opened.length === 0 || isMuted(watched, mock.now().getTime())) return;
  const link = mock.projectLinks.find(
    (l) => l.applet === 'shared' && l.kind === 'server' && l.targetId === server.id,
  );
  const found = opened.length === 1 ? 'one thing' : `${opened.length} things`;
  try {
    postNotification(mock, {
      applet: 'monitor',
      level: 'info',
      title: `${server.name} · The first check found ${found} to look at`,
      body: opened.map((alert) => alert.title).join('\n'),
      link: formatDeepLink(
        { commandId: 'monitor.openServer', payload: { serverId: server.id } },
        brand.executableName,
      ),
      projectId: link?.projectId ?? null,
      environmentKey: link?.environmentKey ?? null,
    });
  } catch {
    // A notification never fails a check.
  }
}

/** What the login can read, again (an access check, or another login): each source's availability follows it. */
export function rereadAccess(mock: MockState, watched: Watched): void {
  if (!watched.read) return;
  const access = accessOf(watched.machine, loginOf(mock, watched));
  watched.read.sources = watched.read.sources.map((source) => {
    const def = watched.machine.sources.find((d) => d.id === source.id);
    return def ? { ...sourceFor(def, access, source.lastReadAt), enabled: source.enabled } : source;
  });
}

/**
 * Check now (`monitor.servers.check`): `checking` for a moment, then the kinds asked for read again. A server that
 * needs the user stays as it is: a check never prompts (§4.3).
 */
export function checkNow(mock: MockState, watched: Watched, kinds: readonly MonitorCheckKind[]): void {
  if (watched.status === 'needsSignIn' || watched.status === 'hostKeyChanged') {
    serverChanged(mock, watched.serverId);
    return;
  }
  // One check at a time: a second Check now joins the one running.
  if (watched.status === 'checking') return;
  if (watched.read === null) return firstCheck(mock, watched);
  const store = monitorStore(mock);
  watched.status = 'checking';
  serverChanged(mock, watched.serverId);
  later(store, CHECK_MS, () => {
    if (store.watched.get(watched.serverId) !== watched || !watched.read) return;
    const now = mock.now().getTime();
    const ago = (n: number): string => iso(now - minutes(n));
    watched.status = null;
    watched.lastCheckedAt = iso(now);
    if (kinds.includes('cycle')) {
      watched.read.latest = latestAt(watched.machine, now);
      writeLines(mock, watched, 2);
    }
    if (kinds.includes('updates')) {
      const firstSeen = new Map(
        watched.read.updates.pending.map((u) => [`${u.name}=${u.to}`, u.firstSeenAt]),
      );
      const updates = watched.machine.updates(ago);
      updates.pending = updates.pending.map((u) => ({
        ...u,
        firstSeenAt: firstSeen.get(`${u.name}=${u.to}`) ?? u.firstSeenAt,
      }));
      watched.read.updates = updates;
    }
    if (kinds.includes('access')) rereadAccess(mock, watched);
    serverChanged(mock, watched.serverId);
  });
}
