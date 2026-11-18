import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { layoutDiagram, type LayoutInput } from '../layout/layout';
import { handleLayoutMessage } from '../layout/messages';
import { runLayout, WORKER_READY_MS, type LayoutWorker } from '../layout/runner';

// Running the layout (WP 5.8 plan §2.4, §11): in a module worker, one per layout, which says it is ready before it is
// given work. A worker that can't be created, fails to load or never says it is ready gives way to the same layout on
// the main thread, and the result says which ran.

const input: LayoutInput = {
  nodes: [
    { id: 0, width: 180, height: 88 },
    { id: 1, width: 200, height: 48 },
  ],
  edges: [{ from: 0, to: 1 }],
};

type Listener = (event: Event) => void;

/** A worker that answers like the real one, unless told otherwise. */
class FakeWorker implements LayoutWorker {
  static created: FakeWorker[] = [];
  readonly posted: unknown[] = [];
  terminated = false;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(
    private readonly behaviour: {
      ready?: boolean;
      loadError?: boolean;
      reply?: (data: unknown) => unknown;
      silent?: boolean;
    } = {},
  ) {
    FakeWorker.created.push(this);
    queueMicrotask(() => {
      if (this.behaviour.loadError) this.emit('error', new Event('error'));
      else if (this.behaviour.ready !== false)
        this.emit('message', new MessageEvent('message', { data: { type: 'ready' } }));
    });
  }

  addEventListener(type: 'message' | 'error' | 'messageerror', listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
    if (this.behaviour.silent) return;
    const data = (this.behaviour.reply ?? handleLayoutMessage)(message);
    setTimeout(() => this.emit('message', new MessageEvent('message', { data })), 1);
  }

  terminate(): void {
    this.terminated = true;
  }

  private emit(type: string, event: Event): void {
    if (!this.terminated) for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

const inline = () => Promise.resolve(layoutDiagram);
const signal = () => new AbortController().signal;

beforeEach(() => {
  FakeWorker.created = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe('runLayout', () => {
  it('lays out in a worker, posting only the numbers, and ends the worker after its answer', async () => {
    const result = await runLayout(input, signal(), { createWorker: () => new FakeWorker(), inline });
    expect(result).toEqual({ ...layoutDiagram(input), runner: 'worker' });
    const [worker] = FakeWorker.created;
    expect(worker?.posted).toEqual([{ type: 'layout', input }]);
    expect(JSON.parse(JSON.stringify(worker?.posted))).toEqual(worker?.posted);
    expect(worker?.terminated).toBe(true);
  });

  it('uses a new worker for each layout', async () => {
    const deps = { createWorker: () => new FakeWorker(), inline };
    await runLayout(input, signal(), deps);
    await runLayout(input, signal(), deps);
    expect(FakeWorker.created).toHaveLength(2);
  });

  it('lays out on the main thread when the worker can’t be created', async () => {
    const createWorker = () => {
      throw new Error('Worker is not defined');
    };
    expect(await runLayout(input, signal(), { createWorker, inline })).toEqual({
      ...layoutDiagram(input),
      runner: 'inline',
    });
  });

  it('lays out on the main thread when the worker fails to load', async () => {
    const result = await runLayout(input, signal(), {
      createWorker: () => new FakeWorker({ loadError: true }),
      inline,
    });
    expect(result.runner).toBe('inline');
    expect(FakeWorker.created[0]?.terminated).toBe(true);
  });

  it('lays out on the main thread when the worker never says it is ready', async () => {
    vi.useFakeTimers();
    const running = runLayout(input, signal(), {
      createWorker: () => new FakeWorker({ ready: false }),
      inline,
    });
    await vi.advanceTimersByTimeAsync(WORKER_READY_MS);
    expect((await running).runner).toBe('inline');
    expect(FakeWorker.created[0]?.posted).toEqual([]);
    expect(FakeWorker.created[0]?.terminated).toBe(true);
  });

  it('waits as long as the layout takes once the worker is ready', async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker({ silent: true });
    const running = runLayout(input, signal(), { createWorker: () => worker, inline });
    await vi.advanceTimersByTimeAsync(WORKER_READY_MS * 5);
    let settled = false;
    void running.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    expect(worker.posted).toHaveLength(1);
  });

  it('rejects a reply that doesn’t place every table, and a reported failure', async () => {
    const short = () =>
      new FakeWorker({ reply: () => ({ type: 'done', result: { positions: [], width: 0, height: 0 } }) });
    await expect(runLayout(input, signal(), { createWorker: short, inline })).rejects.toThrow(/layout/i);
    const failing = () => new FakeWorker({ reply: () => ({ type: 'failed', message: 'dagre broke' }) });
    await expect(runLayout(input, signal(), { createWorker: failing, inline })).rejects.toThrow(
      'dagre broke',
    );
    expect(FakeWorker.created.every((w) => w.terminated)).toBe(true);
  });

  it('rejects CANCELLED when aborted, ending the worker', async () => {
    const controller = new AbortController();
    const worker = new FakeWorker({ silent: true });
    const running = runLayout(input, controller.signal, { createWorker: () => worker, inline });
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(worker.terminated).toBe(true);
  });

  it('rejects CANCELLED at once for a signal already aborted, creating no worker', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runLayout(input, controller.signal, { createWorker: () => new FakeWorker(), inline }),
    ).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(FakeWorker.created).toHaveLength(0);
  });
});
