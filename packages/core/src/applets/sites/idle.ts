// Idle-suspend (sites Phase 3 plan §3.6, Q16). With sites.idleMinutes above 0, a running site the router has served
// nothing for that long is stopped and marked suspended, unless a share, a branch run or a fix task keeps it busy;
// its route stays, waiting to wake it. A request then starts it only through the approved launch plan, with nothing
// to ask (the caller's `start` says no when it would need approval): such a site stays stopped, its route stops
// waking it until the user starts it, and the waiting requests get the stopped page. A woken site keeps its route
// waking until its URL process serves, or ends without serving. Nothing is suspended while the router doesn't listen:
// it sees no activity then, and couldn't wake the site. Queue workers and the scheduler stop with the site.

/** A site's URL process: serving its port, still coming up (starting or restarting), or down. */
export type WakePhase = 'serving' | 'starting' | 'down';

export interface IdleDeps {
  /** sites.idleMinutes; 0 never suspends. */
  minutes(): number;
  /** Whether the router listens. */
  listening(): boolean;
  /** The ids of the sites running now. */
  running(): string[];
  /** Where the site's URL process is. */
  phase(siteId: string): WakePhase;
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
  /** The user started or restarted the site: its idle time counts from now, and it is no longer suspended. */
  started(siteId: string): void;
  /** The user stopped or removed the site: it is no longer suspended, and nothing wakes it. */
  forget(siteId: string): void;
  /** The site's processes changed: a woken site stops waking once it serves, or its start ended without serving. */
  progress(siteId: string): void;
  /** A request waits at `host`: start its site if it is suspended. */
  wake(host: string): Promise<void>;
  isSuspended(siteId: string): boolean;
  /** Whether a request to the site should wait for it: suspended and not refused since, or woken and not serving yet. */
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
  /** Woken sites whose URL process doesn't serve yet: their requests keep waiting. */
  const waking = new Set<string>();
  const attempts = new Map<string, Promise<void>>();

  async function check(): Promise<void> {
    const minutes = deps.minutes();
    if (minutes <= 0) return;
    const now = deps.now();
    if (!deps.listening()) {
      for (const siteId of deps.running()) lastActive.set(siteId, now);
      return;
    }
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

  /** Ends the site's suspension, refusal and wake; the routes follow when one ended. */
  function clear(siteId: string): void {
    const ended = [suspended, refused, waking].map((set) => set.delete(siteId));
    if (ended.includes(true)) deps.changed();
  }

  function started(siteId: string): void {
    lastActive.set(siteId, deps.now());
    clear(siteId);
  }

  function progress(siteId: string): void {
    if (waking.has(siteId) && deps.phase(siteId) !== 'starting') started(siteId);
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

    forget(siteId) {
      lastActive.delete(siteId);
      clear(siteId);
    },

    progress,

    wake(host) {
      const siteId = deps.siteOf(host);
      if (siteId === null || !suspended.has(siteId) || refused.has(siteId)) return Promise.resolve();
      const running = attempts.get(siteId);
      if (running) return running;
      const attempt = (async () => {
        const ok = await deps.start(siteId).catch(() => false);
        // A user stop or removal meanwhile ended the suspension: the wake ends with it.
        if (!suspended.has(siteId)) return;
        if (ok) {
          // The start returns right after spawn: the route keeps waiting until the site serves (#347 B1).
          lastActive.set(siteId, deps.now());
          suspended.delete(siteId);
          waking.add(siteId);
          progress(siteId);
        } else {
          refused.add(siteId);
          deps.changed();
        }
      })().finally(() => attempts.delete(siteId));
      attempts.set(siteId, attempt);
      return attempt;
    },

    isSuspended: (siteId) => suspended.has(siteId),
    wakes: (siteId) => (suspended.has(siteId) && !refused.has(siteId)) || waking.has(siteId),
    stop: () => clearInterval(timer),
  };
}
