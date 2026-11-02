import { toSuiteError, type SuiteError } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

// WP 5.17 (plan §3.4): one completion of a context the user has seen. `ai.complete` sends exactly that context once
// and answers with a run id; the answer follows as `ai.delta` events and exactly one `ai.finished`, to this window
// only. Events that arrive before the run id is known are kept and replayed, so nothing is lost either way round.

export interface CompletionResult {
  status: 'ok' | 'error' | 'cancelled';
  /** The answer so far: all of it when `ok`. */
  text: string;
  error: SuiteError | null;
  /** More than the core's cap of answer text stopped the stream. */
  truncated: boolean;
}

export interface Completion {
  readonly done: Promise<CompletionResult>;
  /** Asks the core to stop; `done` then resolves `cancelled` (or with whatever finished first). */
  cancel(): void;
}

type RunEvent =
  | { kind: 'delta'; runId: string; text: string }
  | {
      kind: 'finished';
      runId: string;
      status: CompletionResult['status'];
      error: SuiteError | null;
      truncated: boolean;
    };

export function startCompletion(
  core: CoreClient,
  contextHash: string,
  onText: (text: string) => void,
): Completion {
  let runId: string | null = null;
  let cancelled = false;
  let text = '';
  const early: RunEvent[] = [];
  let settle: (result: CompletionResult) => void = () => undefined;
  const done = new Promise<CompletionResult>((resolve) => (settle = resolve));

  const apply = (event: RunEvent): void => {
    if (event.kind === 'delta') {
      text += event.text;
      onText(text);
      return;
    }
    stop();
    settle({ status: event.status, text, error: event.error, truncated: event.truncated });
  };
  const receive = (event: RunEvent): void => {
    if (runId === null) early.push(event);
    else if (event.runId === runId) apply(event);
  };
  const offDelta = core.on('ai.delta', (event) => receive({ kind: 'delta', ...event }));
  const offFinished = core.on('ai.finished', (event) =>
    receive({
      kind: 'finished',
      runId: event.runId,
      status: event.status,
      error: event.error,
      truncated: event.truncated,
    }),
  );
  const stop = (): void => {
    offDelta();
    offFinished();
  };
  const askToCancel = (id: string): void => void core.ai.cancel({ runId: id }).catch(() => undefined);

  core.ai.complete({ contextHash }).then(
    (started) => {
      runId = started.runId;
      for (const event of early.splice(0)) if (event.runId === started.runId) apply(event);
      if (cancelled) askToCancel(started.runId);
    },
    (cause: unknown) => {
      stop();
      settle({ status: 'error', text, error: toSuiteError(cause), truncated: false });
    },
  );

  return {
    done,
    cancel() {
      cancelled = true;
      if (runId !== null) askToCancel(runId);
    },
  };
}
