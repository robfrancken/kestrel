import type { ResultInfo } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { flushPromises } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { shallowRef } from 'vue';

import type { ServiceRegistry } from '../../../../../shell/types';
import { createRunFlow } from '../composables/run';
import { createRunTracker } from '../composables/run-events';

// A fast statement re-run: its events can all arrive while the previous results are still being closed. The new
// result must still learn that it is complete (it hears statementFinished only once it exists).

type Listener = (payload: unknown) => void;

function stubCore() {
  const listeners = new Map<string, Listener[]>();
  const emit = (event: string, payload: unknown): void => {
    for (const listener of listeners.get(event) ?? []) listener(payload);
  };
  let runs = 0;
  const info = (resultId: string, complete: boolean): ResultInfo => ({
    resultId,
    runId: null,
    statementIndex: 0,
    columns: [{ name: 'a', typeName: 'int4', kind: 'number', nullable: null, source: null }],
    rowCount: 1,
    complete,
    truncated: false,
    editable: null,
    notEditableReason: null,
  });
  const core = {
    on(event: string, listener: Listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return () => undefined;
    },
    query: {
      run() {
        const runId = `run-${++runs}`;
        const resultId = `result-${runs}`;
        // The core sends a run's events right after its response.
        setTimeout(() => {
          emit('query.statementStarted', { runId, index: 0, startedAt: '' });
          emit('query.resultOpened', { runId, index: 0, result: { ...info(resultId, false), runId } });
          emit('query.statementFinished', {
            runId,
            index: 0,
            status: 'ok',
            durationMs: 1,
            rowsAffected: null,
            notices: [],
            error: null,
            resultId,
            command: 'SELECT',
          });
          emit('query.runFinished', { runId, status: 'ok', durationMs: 1 });
        }, 0);
        return Promise.resolve({ status: 'started', runId, statements: [] });
      },
    },
    results: {
      // Closing the previous results never answers in this test.
      close: () => new Promise(() => undefined),
      info: ({ resultId }: { resultId: string }) => Promise.resolve(info(resultId, true)),
      rows: () => Promise.resolve({ rows: [] }),
    },
  } as unknown as CoreClient;
  return core;
}

describe('a fast re-run', () => {
  it('completes its result even while the previous results are closing', async () => {
    const core = stubCore();
    const tracker = createRunTracker(core);
    const flow = createRunFlow({
      core,
      services: {} as ServiceRegistry,
      settings: { get: () => true } as never,
      connectionId: 'c1',
      sessionKey: 'tab:t1',
      tracker,
      running: shallowRef(false),
      text: () => 'SELECT 1',
      cursor: () => 0,
      selection: () => null,
      dialect: () => 'postgres',
    });
    for (let run = 0; run < 2; run++) {
      await flow.runAll();
      for (let i = 0; i < 20; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        await flushPromises();
      }
    }
    const result = tracker.state.value?.results[0];
    expect(result?.info.resultId).toBe('result-2');
    expect(result?.source.complete.value).toBe(true);
  });
});
