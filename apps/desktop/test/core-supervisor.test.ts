import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createCoreSupervisor, type CoreChild } from '../src/main/core-supervisor';
import { SHUTDOWN_MESSAGE } from '../src/shared/handshake';

interface FakePort {
  name: string;
}

class FakeChild implements CoreChild<FakePort> {
  readonly sent: { message: unknown; transfer: FakePort[] }[] = [];
  killed = false;
  private exitListeners: ((code: number) => void)[] = [];
  /** Exit when told to shut down (a cooperative core). */
  constructor(private readonly cooperative = true) {}
  postMessage(message: unknown, transfer: FakePort[] = []): void {
    this.sent.push({ message, transfer });
    if (this.cooperative && (message as { type?: string }).type === SHUTDOWN_MESSAGE)
      setTimeout(() => this.exit(0), 10);
  }
  on(_event: 'exit', listener: (code: number) => void): void {
    this.exitListeners.push(listener);
  }
  kill(): boolean {
    this.killed = true;
    setTimeout(() => this.exit(1), 0);
    return true;
  }
  exit(code: number): void {
    for (const listener of this.exitListeners.splice(0)) listener(code);
  }
}

function setup(options: { cooperative?: boolean } = {}) {
  const children: FakeChild[] = [];
  const onRestart = vi.fn();
  const onFatal = vi.fn();
  const onStart = vi.fn();
  let channels = 0;
  const supervisor = createCoreSupervisor<FakePort>({
    fork: () => {
      const child = new FakeChild(options.cooperative ?? true);
      children.push(child);
      return child;
    },
    createChannel: () => {
      channels++;
      return { port1: { name: `core-${channels}` }, port2: { name: `window-${channels}` } };
    },
    now: () => Date.now(),
    onStart,
    onRestart,
    onFatal,
  });
  const current = (): FakeChild => {
    const child = children.at(-1);
    if (!child) throw new Error('no child');
    return child;
  };
  return { supervisor, children, current, onRestart, onFatal, onStart };
}

describe('createCoreSupervisor', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('forks the core on start', () => {
    const { supervisor, children, onStart } = setup();
    supervisor.start();
    expect(children).toHaveLength(1);
    expect(onStart).toHaveBeenCalledWith(children[0]);
    expect(supervisor.state()).toBe('running');
  });

  it('restarts a crashed core after a backoff and notifies the windows', async () => {
    const { supervisor, children, current, onRestart } = setup();
    supervisor.start();
    current().exit(1);
    expect(supervisor.state()).toBe('restarting');
    expect(children).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(499);
    expect(children).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(children).toHaveLength(2);
    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(supervisor.state()).toBe('running');
  });

  it('backs off longer on each crash within the window', async () => {
    const { supervisor, children, current } = setup();
    supervisor.start();
    current().exit(1);
    await vi.advanceTimersByTimeAsync(500);
    current().exit(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(children).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(children).toHaveLength(3);
    current().exit(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(children).toHaveLength(4);
  });

  it('shows the fatal screen on the 4th crash within 60 s instead of restarting', async () => {
    const { supervisor, children, current, onFatal, onRestart } = setup();
    supervisor.start();
    for (let crash = 0; crash < 3; crash++) {
      current().exit(1);
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(onRestart).toHaveBeenCalledTimes(3);
    current().exit(139);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(children).toHaveLength(4);
    expect(supervisor.state()).toBe('fatal');
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(onFatal.mock.calls[0]?.[0]).toMatchObject({ crashes: 4, lastExitCode: 139 });
  });

  it('forgets crashes older than 60 s', async () => {
    const { supervisor, current, onFatal } = setup();
    supervisor.start();
    for (let crash = 0; crash < 3; crash++) {
      current().exit(1);
      await vi.advanceTimersByTimeAsync(5000);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    current().exit(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onFatal).not.toHaveBeenCalled();
    expect(supervisor.state()).toBe('running');
  });

  it('restart() after the fatal screen starts a fresh core with a clean history', async () => {
    const { supervisor, children, current, onRestart } = setup();
    supervisor.start();
    for (let crash = 0; crash < 4; crash++) {
      current().exit(1);
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(supervisor.state()).toBe('fatal');
    supervisor.restart();
    expect(children).toHaveLength(5);
    expect(supervisor.state()).toBe('running');
    expect(onRestart).toHaveBeenCalledTimes(4);
    current().exit(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(supervisor.state()).toBe('running');
  });

  it('hands a window port to the core with the window id, and the other end to the window', () => {
    const { supervisor, current } = setup();
    supervisor.start();
    const posted: { channel: string; transfer: FakePort[] }[] = [];
    supervisor.connectWindow(
      { postMessage: (channel, _m, transfer) => posted.push({ channel, transfer }) },
      'w-1',
    );
    expect(current().sent).toEqual([
      { message: { type: 'window-port', windowId: 'w-1' }, transfer: [{ name: 'core-1' }] },
    ]);
    expect(posted).toEqual([{ channel: 'suite:core-port', transfer: [{ name: 'window-1' }] }]);
  });

  it('queues a window connect while the core restarts and serves it from the new core', async () => {
    const { supervisor, children, current } = setup();
    supervisor.start();
    current().exit(1);
    const posted: FakePort[][] = [];
    supervisor.connectWindow({ postMessage: (_c, _m, transfer) => posted.push(transfer) }, 'w-2');
    expect(posted).toEqual([]);
    await vi.advanceTimersByTimeAsync(500);
    expect(children[1]?.sent.map((s) => s.message)).toEqual([{ type: 'window-port', windowId: 'w-2' }]);
    expect(posted).toHaveLength(1);
  });

  it('a window that closed while the core restarted does not stop the restart', async () => {
    const { supervisor, children, onRestart } = setup();
    supervisor.start();
    children[0]?.exit(1);
    supervisor.connectWindow(
      {
        postMessage: () => {
          throw new Error('Object has been destroyed');
        },
      },
      'gone',
    );
    const posted: unknown[] = [];
    supervisor.connectWindow({ postMessage: (_c, _m, transfer) => posted.push(transfer) }, 'alive');
    await vi.advanceTimersByTimeAsync(500);
    expect(children).toHaveLength(2);
    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(posted).toHaveLength(1);
    expect(supervisor.state()).toBe('running');
  });

  it('shutdown asks the core to close and resolves when it exits, without restarting', async () => {
    const { supervisor, children, current, onRestart } = setup();
    supervisor.start();
    const done = supervisor.shutdown();
    expect(current().sent.at(-1)?.message).toEqual({ type: SHUTDOWN_MESSAGE });
    await vi.advanceTimersByTimeAsync(10);
    await done;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(children).toHaveLength(1);
    expect(current().killed).toBe(false);
    expect(onRestart).not.toHaveBeenCalled();
    expect(supervisor.state()).toBe('stopped');
  });

  it('shutdown resolves within 3 s and kills a core that never answers', async () => {
    const { supervisor, current } = setup({ cooperative: false });
    supervisor.start();
    let resolved = false;
    void supervisor.shutdown().then(() => (resolved = true));
    await vi.advanceTimersByTimeAsync(2999);
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(resolved).toBe(true);
    expect(current().killed).toBe(true);
  });

  it('crash() kills the running core, which then restarts', async () => {
    const { supervisor, children, current } = setup();
    supervisor.start();
    supervisor.crash();
    expect(current().killed).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(children).toHaveLength(2);
  });
});
