import { SHUTDOWN_MESSAGE } from '../shared/handshake';
import { connectMainPort, connectWindowPort, type ChannelFactory, type PortTarget } from './ports';

// The core supervisor (WP 1.8 item 2, spec 01 §9): forks the core, restarts it after a crash with backoff (at most
// 3 restarts in 60 s; the 4th crash shows the fatal screen), wires window ports, and shuts the core down on quit.

/** The core utility process, typed structurally so the policy is unit-tested with a fake. */
export interface CoreChild<Port> {
  postMessage(message: unknown, transfer?: Port[]): void;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
}

export interface FatalInfo {
  /** Crashes inside the window, counting the last one. */
  crashes: number;
  lastExitCode: number | null;
}

export interface CoreSupervisorOptions<Port> {
  fork(): CoreChild<Port>;
  createChannel: ChannelFactory<Port>;
  now?: () => number;
  /** Each core that starts, first or restarted: the main RPC server attaches to it here. */
  onStart?(child: CoreChild<Port>): void;
  /** A restarted core is up: every window re-handshakes. */
  onRestart(): void;
  onFatal(info: FatalInfo): void;
  onCrash?(exitCode: number): void;
}

export type SupervisorState = 'idle' | 'running' | 'restarting' | 'fatal' | 'stopping' | 'stopped';

export interface CoreSupervisor<Port> {
  start(): void;
  /** Hands a window a port to the current core; queued while the core restarts. */
  connectWindow(target: PortTarget<Port>, windowId: string | null): void;
  /** A port for the main process's own calls; null while no core runs. */
  connectMain(): Port | null;
  /** After the fatal screen: start a fresh core and forget the crash history. */
  restart(): void;
  /** Asks the core to close its connections and exit; kills it after `timeoutMs`. Resolves either way. */
  shutdown(timeoutMs?: number): Promise<void>;
  /** Kills the running core as a crash would (test builds). */
  crash(): void;
  state(): SupervisorState;
}

export const CRASH_WINDOW_MS = 60_000;
export const MAX_RESTARTS = 3;
const BACKOFF_MS = [500, 1000, 2000];

export function createCoreSupervisor<Port>(options: CoreSupervisorOptions<Port>): CoreSupervisor<Port> {
  const now = options.now ?? Date.now;
  let state: SupervisorState = 'idle';
  let child: CoreChild<Port> | null = null;
  let crashes: number[] = [];
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let pending: { target: PortTarget<Port>; windowId: string | null }[] = [];
  let stopped: (() => void) | null = null;

  /** A window may have closed since it asked; that must not stop the others or the restart. */
  function handOver(core: CoreChild<Port>, target: PortTarget<Port>, windowId: string | null): void {
    try {
      connectWindowPort(core, target, windowId, options.createChannel);
    } catch {
      // The window is gone: nothing to connect.
    }
  }

  function spawn(isRestart: boolean): void {
    const current = options.fork();
    child = current;
    state = 'running';
    current.on('exit', (code) => onExit(current, code));
    options.onStart?.(current);
    for (const request of pending.splice(0)) handOver(current, request.target, request.windowId);
    if (isRestart) options.onRestart();
  }

  function onExit(exited: CoreChild<Port>, code: number): void {
    if (exited !== child) return;
    child = null;
    if (state === 'stopping') {
      state = 'stopped';
      stopped?.();
      return;
    }
    if (state !== 'running') return;
    options.onCrash?.(code);
    const time = now();
    crashes = [...crashes.filter((at) => time - at < CRASH_WINDOW_MS), time];
    if (crashes.length > MAX_RESTARTS) {
      state = 'fatal';
      options.onFatal({ crashes: crashes.length, lastExitCode: code });
      return;
    }
    state = 'restarting';
    const delay = BACKOFF_MS[Math.min(crashes.length - 1, BACKOFF_MS.length - 1)] ?? 0;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (state === 'restarting') spawn(true);
    }, delay);
  }

  return {
    start() {
      if (state === 'idle') spawn(false);
    },
    connectWindow(target, windowId) {
      if (child && state === 'running') handOver(child, target, windowId);
      else if (state !== 'stopping' && state !== 'stopped') pending.push({ target, windowId });
    },
    connectMain() {
      return child && state === 'running' ? connectMainPort(child, options.createChannel) : null;
    },
    restart() {
      if (state !== 'fatal') return;
      crashes = [];
      spawn(true);
    },
    shutdown(timeoutMs = 3000) {
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      pending = [];
      const running = child;
      if (!running) {
        state = 'stopped';
        return Promise.resolve();
      }
      state = 'stopping';
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          running.kill();
          state = 'stopped';
          resolve();
        }, timeoutMs);
        stopped = () => {
          clearTimeout(timer);
          resolve();
        };
        try {
          running.postMessage({ type: SHUTDOWN_MESSAGE });
        } catch {
          // The core is already gone; its exit (or the timer) resolves.
        }
      });
    },
    crash() {
      if (child && state === 'running') child.kill();
    },
    state: () => state,
  };
}
