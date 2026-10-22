import { suiteError } from '@suite/contracts';

import type { LayoutInput, LayoutResult } from './layout';
import { isLayoutReply, type WorkerRequest } from './messages';

// Running the layout (WP 5.8 plan §2.4, §11): in a module worker, one per layout, so a big schema never blocks the
// window. The worker says it is ready when it has loaded; only then is it given the work, and it may take as long as
// the layout takes. A worker that can't be created, fails to load or isn't ready within WORKER_READY_MS gives way to
// the same layout on the main thread (the packaged app's first renderer worker is the risk this covers), and the
// result says which ran. The worker is given numbers only, never a table's name.

export type LayoutRunner = 'worker' | 'inline';

/** How long a worker may take to load before the layout runs on the main thread instead. */
export const WORKER_READY_MS = 2000;

/** What runLayout needs of a Worker. */
export interface LayoutWorker {
  postMessage(message: unknown): void;
  terminate(): void;
  addEventListener(type: 'message' | 'error' | 'messageerror', listener: (event: Event) => void): void;
}

export interface LayoutRunnerDeps {
  createWorker(): LayoutWorker;
  /** The layout itself, loaded only when the worker can't run it. */
  inline(): Promise<(input: LayoutInput) => LayoutResult>;
}

const defaults: LayoutRunnerDeps = {
  createWorker: () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
  inline: async () => (await import('./layout')).layoutDiagram,
};

const cancelled = () => suiteError('CANCELLED', 'Cancelled');

export async function runLayout(
  input: LayoutInput,
  signal: AbortSignal,
  deps: LayoutRunnerDeps = defaults,
): Promise<LayoutResult & { runner: LayoutRunner }> {
  if (signal.aborted) throw cancelled();
  const fromWorker = await inWorker(input, signal, () => deps.createWorker());
  if (fromWorker !== null) return { ...fromWorker, runner: 'worker' };
  const layout = await deps.inline();
  if (signal.aborted) throw cancelled();
  return { ...layout(input), runner: 'inline' };
}

/** The layout from a worker, or null when no worker started, so the caller lays out on the main thread. */
function inWorker(
  input: LayoutInput,
  signal: AbortSignal,
  create: () => LayoutWorker,
): Promise<LayoutResult | null> {
  let worker: LayoutWorker;
  try {
    worker = create();
  } catch {
    return Promise.resolve(null);
  }
  return new Promise((resolve, reject) => {
    let ready = false;
    let done = false;
    const finish = (settle: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      worker.terminate();
      settle();
    };
    const fail = (message: string) => finish(() => reject(suiteError('INTERNAL', message)));
    const onAbort = () => finish(() => reject(cancelled()));

    const timer = setTimeout(() => finish(() => resolve(null)), WORKER_READY_MS);
    signal.addEventListener('abort', onAbort, { once: true });
    // Before it is ready, an error is the worker failing to load (a CSP or packaging problem): lay out inline.
    worker.addEventListener('error', () =>
      ready ? fail('The layout worker stopped') : finish(() => resolve(null)),
    );
    worker.addEventListener('messageerror', () =>
      fail('The layout worker sent a message that could not be read'),
    );
    worker.addEventListener('message', (event) => {
      const data: unknown = (event as MessageEvent).data;
      if (!ready) {
        if (typeof data !== 'object' || data === null || (data as { type?: unknown }).type !== 'ready')
          return fail('The layout worker answered before it was ready');
        ready = true;
        clearTimeout(timer);
        const request: WorkerRequest = { type: 'layout', input };
        return worker.postMessage(request);
      }
      if (!isLayoutReply(data, input.nodes.length))
        return fail('The layout worker sent a layout that doesn’t place every table');
      if (data.type === 'failed') return fail(data.message);
      finish(() => resolve(data.result));
    });
  });
}
