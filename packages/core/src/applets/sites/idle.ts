// Idle-suspend (sites Phase 3 plan §3.6, Q16). With sites.idleMinutes above 0, a running site the router has served
// nothing for that long is stopped and marked suspended, unless a share, a branch run or a fix task keeps it busy;
// its route stays, waiting to wake it. A request then starts it only through the approved launch plan, with nothing
// to ask (the caller's `start` says no when it would need approval): such a site stays stopped, its route stops
// waking it until the user starts it, and the waiting requests get the stopped page. Queue workers and the scheduler
// stop with the site.

export interface IdleDeps {
  /** sites.idleMinutes; 0 never suspends. */
  minutes(): number;
  /** The ids of the sites running now. */
  running(): string[];
  /** A share, a branch run in progress or a fix task: the site isn't suspended. */
  busy(siteId: string): boolean;
  /** Stops the site's processes. */
  suspend(siteId: string): Promise<void>;
  /** Starts the site without asking anything; false when it would need approval, or couldn't start. */
  start(siteId: string): Promise<boolean>;
  /** The site a router host names, or null. */
  siteOf(host: string): string | null;
  /** Which sites wake changed: the router's routes follow. */
  changed(): void;
  now(): number;
}

export interface IdleWatch {
  /** The hosts the router served since its last report. */
  touch(hosts: readonly string[]): void;
  /** The site started (the user, a wake): its idle time counts from now, and it is no longer suspended. */
  started(siteId: string): void;
  /** A request waits at `host`: start its site if it is suspended. */
  wake(host: string): Promise<void>;
  isSuspended(siteId: string): boolean;
  /** Whether a request to the site should wake it: suspended, and not refused since. */
  wakes(siteId: string): boolean;
  stop(): void;
}

/** How often the running sites are checked. */
const CHECK_MS = 30_000;
const MINUTE = 60_000;

export function idleWatch(deps: IdleDeps): IdleWatch {
  const lastActive = new Map<string, number>();
  const suspended = new Set<string>();
  /** Suspended sites a wake couldn't start (they need approval): requests get the stopped page. */
  const refused = new Set<string>();
  const waking = new Map<string, Promise<void>>();

  async function check(): Promise<void> {
    const minutes = deps.minutes();
    if (minutes <= 0) return;
    const now = deps.now();
    for (const siteId of deps.running()) {
      const last = lastActive.get(siteId);
      if (last === undefined) {
        lastActive.set(siteId, now);
        continue;
      }
      if (now - last < minutes * MINUTE || deps.busy(siteId) || suspended.has(siteId)) continue;
      suspended.add(siteId);
      try {
        await deps.suspend(siteId);
      } catch {
        // It keeps running: it is not suspended.
        suspended.delete(siteId);
      }
      deps.changed();
    }
  }

  const timer = setInterval(() => void check(), CHECK_MS);

  function started(siteId: string): void {
    lastActive.set(siteId, deps.now());
    const wasSuspended = suspended.delete(siteId);
    const wasRefused = refused.delete(siteId);
    if (wasSuspended || wasRefused) deps.changed();
  }

  return {
    touch(hosts) {
      const now = deps.now();
      for (const host of hosts) {
        const siteId = deps.siteOf(host);
        if (siteId !== null) lastActive.set(siteId, now);
      }
    },

    started,

    wake(host) {
      const siteId = deps.siteOf(host);
      if (siteId === null || !suspended.has(siteId) || refused.has(siteId)) return Promise.resolve();
      const running = waking.get(siteId);
      if (running) return running;
      const attempt = (async () => {
        const ok = await deps.start(siteId).catch(() => false);
        if (ok) started(siteId);
        else {
          refused.add(siteId);
          deps.changed();
        }
      })().finally(() => waking.delete(siteId));
      waking.set(siteId, attempt);
      return attempt;
    },

    isSuspended: (siteId) => suspended.has(siteId),
    wakes: (siteId) => suspended.has(siteId) && !refused.has(siteId),
    stop: () => clearInterval(timer),
  };
}
