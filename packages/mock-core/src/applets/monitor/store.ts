import type {
  MONITOR_SWITCHABLE_RULES,
  MonitorAlert,
  MonitorErrorGroup,
  MonitorFeed,
  MonitorIgnore,
  MonitorLatest,
  MonitorLogEntry,
  MonitorLogSource,
  MonitorScan,
  MonitorService,
  MonitorUpdates,
  SuiteErrorCode,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { MockState } from '#mock-core/runtime/state';
import type { Machine } from './machines';

// The monitor applet's state in the mock (monitor applet design §4.12, WP 16.6): the watched Servers and what each
// one's checks have read, in memory like the deploy applet's (the scenarios seed it on every load). The timers that
// play the checks (activity.ts) live here too, so a closed window or a closed mock stops them.

/** A rule a server can switch off; `hostKeyChanged` is always on. */
export type SwitchableRule = (typeof MONITOR_SWITCHABLE_RULES)[number];

/** What a check found that overrides the state the data gives (§5.2): before the first check, or when it can't run. */
export type WatchedStatus = 'checking' | 'needsSignIn' | 'hostKeyChanged' | 'unreachable';

/** A health gap: the app wasn't checking, or the server couldn't be reached (MON-4). */
export interface WatchedGap {
  from: number;
  to: number;
  reason: 'notChecked' | 'unreachable';
}

/** One watched Server and what its checks have read. */
export interface Watched {
  serverId: string;
  /** The saved Server record whose login reads it (`monitor.servers.setLogin`); its own by default. */
  loginServerId: string;
  /** The fake machine behind it; its first check reads it. */
  machine: Machine;
  status: WatchedStatus | null;
  lastCheckedAt: string | null;
  lastError: SuiteErrorCode | null;
  mutedUntil: string | null;
  /** Health exists from here on: when watching began, or when its data was deleted. */
  dataSince: number;
  gaps: WatchedGap[];
  /** Null until the first check has read them. */
  read: WatchedRead | null;
  /** Rules switched off for this server (`monitor.rules.setForServer`). */
  rulesOff: Set<SwitchableRule>;
  /** The user's pins by unit (`monitor.services.pin`), applied over what the checks read. */
  pins: Map<string, boolean>;
  /** File sources the user added (`monitor.logs.addSource`): settings, so deleting the data keeps them. */
  addedSources: MonitorLogSource[];
}

/** What the checks read: the latest sample, the services, the log sources and lines, the groups and the updates. */
export interface WatchedRead {
  /** When the machine booted, in ms: its uptime grows from there. */
  bootedAt: number;
  latest: MonitorLatest;
  services: MonitorService[];
  sources: MonitorLogSource[];
  /** Newest first. */
  entries: MonitorLogEntry[];
  groups: Map<string, MonitorErrorGroup>;
  /** Each machine group's id here, by its key, so new lines join their group. */
  groupKeys: Map<string, string>;
  updates: MonitorUpdates;
}

export interface MonitorStore {
  watched: Map<string, Watched>;
  /** Data kept by `unwatch` without `deleteData`, by server id: watching again picks it up. */
  kept: Map<string, Watched>;
  alerts: Map<string, MonitorAlert>;
  /** Windows that focus each server (samples) or follow its logs (lines), by server id then origin id. */
  focus: Map<string, Map<string, OriginPort>>;
  live: Map<string, Map<string, OriginPort>>;
  /** Every pending timer, so the mock's close clears them. */
  timers: Set<ReturnType<typeof setTimeout>>;
  /** Whether the background cycle runs: while anything is watched. */
  cycling: boolean;
  /** Throttled events: the last time each was sent, and a trailing send waiting, by `<event>:<server id>`. */
  sentAt: Map<string, number>;
  trailing: Set<string>;
  /** Servers whose samples or lines are being played, so a second window doesn't start a second loop. */
  sampling: Set<string>;
  logging: Set<string>;
  seq: number;
  /** Phase 2 (WP 16.9): ignores by finding id, when each finding was first seen, and the scans, newest first. */
  ignores: Map<string, MonitorIgnore>;
  firstSeen: Map<string, number>;
  scans: MonitorScan[];
  /** Each feed's last refresh; null until one ran. */
  feeds: Record<MonitorFeed, string | null>;
}

const stores = new WeakMap<MockState, MonitorStore>();

/** The mock's monitor state; the first use registers its clean-up with the mock's lifecycle. */
export function monitorStore(mock: MockState): MonitorStore {
  let store = stores.get(mock);
  if (!store) {
    const created: MonitorStore = {
      watched: new Map(),
      kept: new Map(),
      alerts: new Map(),
      focus: new Map(),
      live: new Map(),
      timers: new Set(),
      cycling: false,
      sentAt: new Map(),
      trailing: new Set(),
      sampling: new Set(),
      logging: new Set(),
      seq: 0,
      ignores: new Map(),
      firstSeen: new Map(),
      scans: [],
      feeds: { osv: null, endOfLife: null },
    };
    store = created;
    stores.set(mock, created);
    // Focus and live logs are tied to the window that asked (§4.13): they end with it.
    mock.lifecycle.released.push((origin) => {
      for (const windows of [...created.focus.values(), ...created.live.values()]) windows.delete(origin.id);
    });
    mock.lifecycle.closed.push(() => {
      for (const timer of created.timers) clearTimeout(timer);
      created.timers.clear();
    });
  }
  return store;
}

/** A short id unique in this mock: `<prefix>_<n>`. */
export function nextId(store: MonitorStore, prefix: string): string {
  store.seq += 1;
  return `${prefix}_${store.seq}`;
}

/** Runs `run` after `ms` unless the mock closes first. Never keeps a Node process alive on its own. */
export function later(store: MonitorStore, ms: number, run: () => void): void {
  const timer = setTimeout(() => {
    store.timers.delete(timer);
    run();
  }, ms);
  (timer as { unref?: () => void }).unref?.();
  store.timers.add(timer);
}
