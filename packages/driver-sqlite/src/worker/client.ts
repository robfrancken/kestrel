import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import { suiteError, type SuiteErrorException } from '@suite/contracts';
import type { ExecuteOptions, ExecuteResult } from '@suite/driver-api';

import { openError, queryError } from '../errors';
import type { FromWorker, OpenOptions, QueryParam, QueryRow, SqliteBindValue, ToWorker } from './protocol';

// The main-thread end of one worker (WP 1.3 item 2): starts it, sends one request at a time, and turns its replies
// into promises. `terminate` is how cancel works: it rejects whatever is in flight at once and lets the thread go.

/** The file the app's build makes from worker.ts (electron-vite entry `sqlite-worker`). */
const BUILT_WORKER = 'sqlite-worker.js';

/**
 * Where the worker's code is. In the app this module is bundled into `out/main` (possibly a chunk folder below it)
 * next to `sqlite-worker.js`; in tests it is the TypeScript source, which Node runs directly.
 */
export function workerFile(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const folder of [here, dirname(here)]) {
    const built = join(folder, BUILT_WORKER);
    if (existsSync(built)) return built;
  }
  return join(here, 'worker.ts');
}

type Reply = Extract<FromWorker, { id: number }>;

interface Pending {
  resolve(reply: Reply): void;
  reject(error: SuiteErrorException): void;
  /** Receives a streaming request's `columns` and `rows` messages. */
  stream?(message: Reply): void;
}

/** Messages that are part of a stream, not its end. */
const STREAMING = new Set<Reply['type']>(['columns', 'rows']);

const lost = () => suiteError('CONNECTION_LOST', 'The SQLite session is closed');

export class WorkerClient {
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private queue: Promise<unknown> = Promise.resolve();
  private failure: SuiteErrorException | null = null;
  /** `db.inTransaction` as the worker last reported it. */
  inTransaction = false;
  /** Resolves when the thread has exited. */
  readonly exited: Promise<void>;

  private constructor(
    private readonly worker: Worker,
    readonly version: string,
  ) {
    this.exited = new Promise((resolve) => worker.once('exit', () => resolve()));
    worker.on('message', (message: FromWorker) => {
      if (!('id' in message)) return;
      const waiting = this.pending.get(message.id);
      if (STREAMING.has(message.type)) {
        waiting?.stream?.(message);
        return;
      }
      if (message.type === 'executed' || message.type === 'failed')
        this.inTransaction = message.inTransaction;
      this.pending.delete(message.id);
      waiting?.resolve(message);
    });
    worker.once('exit', () => this.stop(lost()));
    worker.once('error', () => this.stop(suiteError('INTERNAL', 'The SQLite worker stopped unexpectedly')));
  }

  /** Starts a worker and opens the database in it. */
  static start(options: OpenOptions, signal: AbortSignal): Promise<WorkerClient> {
    if (signal.aborted) return Promise.reject(suiteError('CANCELLED', 'Opening the database was cancelled'));
    const worker = new Worker(workerFile(), { workerData: options });
    return new Promise<WorkerClient>((resolve, reject) => {
      const fail = (error: SuiteErrorException): void => {
        cleanup();
        void worker.terminate();
        reject(error);
      };
      const onAbort = () => fail(suiteError('CANCELLED', 'Opening the database was cancelled'));
      const onExit = () =>
        fail(suiteError('INTERNAL', 'The SQLite worker exited while opening the database'));
      const onError = (error: Error) =>
        fail(suiteError('INTERNAL', `The SQLite worker could not start: ${error.message}`));
      const onMessage = (message: FromWorker) => {
        if (message.type === 'openFailed') fail(openError(message.error, options.file));
        else if (message.type === 'opened') {
          cleanup();
          resolve(new WorkerClient(worker, message.version));
        }
      };
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort);
        worker.off('exit', onExit);
        worker.off('error', onError);
        worker.off('message', onMessage);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      worker.on('exit', onExit);
      worker.on('error', onError);
      worker.on('message', onMessage);
    });
  }

  get threadId(): number {
    return this.worker.threadId;
  }

  /** False once the client was closed or terminated, or the thread died. */
  get running(): boolean {
    return this.failure === null;
  }

  /** Runs a catalog query and returns all its rows. */
  async query(sql: string, params: QueryParam[] = []): Promise<QueryRow[]> {
    const reply = await this.request((id) => ({ type: 'query', id, sql, params }));
    return reply.type === 'queried' ? reply.rows : [];
  }

  /**
   * Runs one statement with `params` bound to its `?`, passing its columns and row batches on. Each batch is
   * acknowledged only after `onRows` settles, and the worker waits for that before reading on: the backpressure.
   * When `onRows` fails, the stream stops and the call rejects with that failure.
   */
  async execute(
    sql: string,
    command: string | null,
    params: SqliteBindValue[],
    options: Pick<ExecuteOptions, 'batchSize' | 'onColumns' | 'onRows'>,
  ): Promise<ExecuteResult> {
    let consumerError: { error: unknown } | null = null;
    const batchSize = Math.max(1, Math.trunc(options.batchSize));
    const reply = await this.request(
      (id) => ({ type: 'execute', id, sql, params, command, batchSize }),
      (message) => {
        // The callbacks run inside the worker's message listener: a throw here must become this call's rejection,
        // never an uncaught exception on the core's thread.
        if (message.type === 'columns') {
          try {
            options.onColumns(message.columns);
          } catch (error) {
            consumerError = { error };
          }
          return;
        }
        if (message.type !== 'rows') return;
        const ack = (stop: boolean) => {
          if (this.running) this.worker.postMessage({ type: 'ack', id: message.id, stop } satisfies ToWorker);
        };
        // After a failed callback the stream only needs stopping.
        if (consumerError) {
          ack(true);
          return;
        }
        Promise.resolve()
          .then(() => options.onRows(message.rows))
          .then(
            () => ack(false),
            (error: unknown) => {
              consumerError = { error };
              ack(true);
            },
          );
      },
    );
    if (consumerError) throw (consumerError as { error: unknown }).error;
    if (reply.type !== 'executed') throw suiteError('INTERNAL', 'The SQLite worker answered out of turn');
    return reply.result;
  }

  /** Closes the database cleanly and ends the thread. */
  async close(): Promise<void> {
    if (!this.running) return;
    await this.request((id) => ({ type: 'close', id })).catch(() => undefined);
    this.stop(lost());
    await this.exited;
  }

  /**
   * Rejects everything in flight with `reason` and stops the thread. Returns at once: a statement busy inside SQLite's
   * native code only stops when it next returns to JavaScript, and nothing here waits for that.
   */
  terminate(reason: SuiteErrorException): void {
    this.stop(reason);
  }

  /** Sends one request after the previous one finished. Rejects with the mapped error when the worker reports one. */
  private request(build: (id: number) => ToWorker, stream?: (message: Reply) => void): Promise<Reply> {
    if (this.failure) return Promise.reject(lost());
    // A request already queued when the client stops gets the stop's reason (CANCELLED for a cancel).
    const run = async (): Promise<Reply> => {
      if (this.failure) throw this.failure;
      const id = this.nextId++;
      const message = build(id);
      const reply = await new Promise<Reply>((resolve, reject) => {
        this.pending.set(id, stream ? { resolve, reject, stream } : { resolve, reject });
        this.worker.postMessage(message);
      });
      if (reply.type === 'failed') throw queryError(reply.error, 'sql' in message ? message.sql : '');
      return reply;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private stop(reason: SuiteErrorException): void {
    if (this.failure) return;
    this.failure = reason;
    for (const waiting of this.pending.values()) waiting.reject(reason);
    this.pending.clear();
    void this.worker.terminate();
  }
}
