import { randomUUID } from 'node:crypto';

import { AI_DELTA_MAX_BYTES, suiteError, toSuiteError, type SuiteError } from '@suite/contracts';

import type { EventBus, OriginPort } from '../services';
import { cutUtf8 } from '../util/utf8';
import type { StoredContext } from './context/store';
import type { CompletionResult } from './http';

// AI completions in flight (WP 5.16 plan §3.4), after code.run's pattern: `start` answers the run id and begins in
// setImmediate, so no event reaches the window before it knows the id. The answer goes to that window only, as
// ai.delta events batched every 50 ms or 4 KiB and split at AI_DELTA_MAX_BYTES, then exactly one ai.finished. Cancel,
// a closed window and the core closing abort a run; AI turned off, or its provider removed or re-keyed, aborts the
// provider call underneath, which ends the run as cancelled too. Two runs per window, four in all. Nothing outlives a
// run: no prompt, answer or conversation is kept.

export const RUNS_PER_WINDOW = 2;
export const RUNS_MAX = 4;
/** Delta batching: what a delta waits for at most, and the size that sends it at once. */
export const DELTA_FLUSH_MS = 50;
export const DELTA_FLUSH_BYTES = 4 * 1024;

export interface AiRunsDeps {
  events: Pick<EventBus, 'toOrigin'>;
  /** Sends the context to its provider, each piece of the answer to `onText`, until `signal` aborts. */
  send(
    context: StoredContext,
    onText: (text: string) => void,
    signal: AbortSignal,
  ): Promise<CompletionResult>;
}

export interface AiRuns {
  /** INVALID_INPUT `busy` when the window has two runs, or the core four. */
  ensureRoom(origin: OriginPort): void;
  start(context: StoredContext, origin: OriginPort): { runId: string };
  /** NOT_FOUND for a run that isn't running, or that another window owns. */
  cancel(runId: string, origin: OriginPort): void;
  releaseOrigin(origin: OriginPort): void;
  abortAll(): void;
}

interface Run {
  runId: string;
  origin: OriginPort;
  controller: AbortController;
  buffer: string;
  timer: ReturnType<typeof setTimeout> | null;
}

/** `text` in pieces of at most AI_DELTA_MAX_BYTES of UTF-8, none splitting a character. */
export function deltaPieces(text: string): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (Buffer.byteLength(rest) > AI_DELTA_MAX_BYTES) {
    const piece = cutUtf8(rest, AI_DELTA_MAX_BYTES);
    pieces.push(piece);
    rest = rest.slice(piece.length);
  }
  if (rest !== '') pieces.push(rest);
  return pieces;
}

export function createAiRuns(deps: AiRunsDeps): AiRuns {
  const runs = new Map<string, Run>();

  const flush = (run: Run): void => {
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
    const text = run.buffer;
    run.buffer = '';
    for (const piece of deltaPieces(text))
      deps.events.toOrigin(run.origin, 'ai.delta', { runId: run.runId, text: piece });
  };

  const onText = (run: Run, text: string): void => {
    if (run.controller.signal.aborted || text === '') return;
    run.buffer += text;
    if (Buffer.byteLength(run.buffer) >= DELTA_FLUSH_BYTES) flush(run);
    else run.timer ??= setTimeout(() => flush(run), DELTA_FLUSH_MS);
  };

  const finish = (
    run: Run,
    outcome: { status: 'ok' | 'error' | 'cancelled' } & Partial<CompletionResult> & { error?: SuiteError },
  ): void => {
    if (!runs.delete(run.runId)) return;
    if (outcome.status === 'cancelled') {
      if (run.timer) clearTimeout(run.timer);
      run.buffer = '';
    } else flush(run);
    deps.events.toOrigin(run.origin, 'ai.finished', {
      runId: run.runId,
      status: outcome.status,
      error: outcome.error ?? null,
      usage: outcome.usage ?? null,
      truncated: outcome.truncated ?? false,
    });
  };

  return {
    ensureRoom(origin) {
      const all = [...runs.values()];
      if (
        all.length >= RUNS_MAX ||
        all.filter((run) => run.origin.id === origin.id).length >= RUNS_PER_WINDOW
      )
        throw suiteError('INVALID_INPUT', 'Wait for an answer to finish', { data: { reason: 'busy' } });
    },
    start(context, origin) {
      const run: Run = {
        runId: `ai_${randomUUID()}`,
        origin,
        controller: new AbortController(),
        buffer: '',
        timer: null,
      };
      runs.set(run.runId, run);
      setImmediate(() => {
        if (run.controller.signal.aborted) return finish(run, { status: 'cancelled' });
        deps
          .send(context, (text) => onText(run, text), run.controller.signal)
          .then(
            (result) => finish(run, { status: 'ok', ...result }),
            (error: unknown) => {
              const failure = toSuiteError(error);
              // Aborted here, or underneath (AI turned off, the provider removed or re-keyed): cancelled, not failed.
              if (run.controller.signal.aborted || failure.code === 'CANCELLED')
                finish(run, { status: 'cancelled' });
              else finish(run, { status: 'error', error: failure });
            },
          );
      });
      return { runId: run.runId };
    },
    cancel(runId, origin) {
      const run = runs.get(runId);
      if (!run || run.origin.id !== origin.id) throw suiteError('NOT_FOUND', `No AI run ${runId}`);
      run.controller.abort();
      finish(run, { status: 'cancelled' });
    },
    releaseOrigin(origin) {
      for (const run of [...runs.values()])
        if (run.origin.id === origin.id) {
          run.controller.abort();
          finish(run, { status: 'cancelled' });
        }
    },
    abortAll() {
      for (const run of [...runs.values()]) {
        run.controller.abort();
        finish(run, { status: 'cancelled' });
      }
    },
  };
}
