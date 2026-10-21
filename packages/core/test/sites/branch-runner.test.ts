import { suiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { runSteps, stepDetail, type RunStep } from '#core/applets/sites/branches/runner';

// Local sites design §9.1 and the review of #143: a run goes step by step, telling each step's state; a failure stops
// at its step and says why in the core's own words; a cancel stops the running step and keeps what was done.

function record() {
  const progress: string[] = [];
  const at: string[] = [];
  return {
    progress,
    at,
    hooks: {
      progress: (step: string, state: string, detail?: string) =>
        progress.push(detail === undefined ? `${step}:${state}` : `${step}:${state}:${detail}`),
      at: (step: string, state: string) => at.push(`${step}:${state}`),
    },
  };
}

const done = (id: string): RunStep => ({ id, run: () => Promise.resolve(undefined) });

describe('running steps', () => {
  it('runs every step in order and finishes ok', async () => {
    const { progress, at, hooks } = record();
    const skipped: RunStep = {
      id: 'dropDatabase',
      run: () => Promise.resolve({ skipped: 'No database of its own' }),
    };
    expect(
      await runSteps([done('worktree'), skipped, done('start')], hooks, new AbortController().signal),
    ).toEqual({
      outcome: 'ok',
    });
    expect(progress).toEqual([
      'worktree:running',
      'worktree:done',
      'dropDatabase:running',
      'dropDatabase:skipped:No database of its own',
      'start:running',
      'start:done',
    ]);
    expect(at).toEqual(['worktree:running', 'dropDatabase:running', 'start:running']);
  });

  it('stops at a failing step, saying why without the tool’s output', async () => {
    const { progress, hooks } = record();
    const failing: RunStep = {
      id: 'migrate',
      run: () => Promise.reject(suiteError('TOOL_FAILED', 'php exited with code 1')),
    };
    expect(
      await runSteps([done('worktree'), failing, done('start')], hooks, new AbortController().signal),
    ).toEqual({
      outcome: 'failed',
      step: 'migrate',
    });
    expect(progress).toEqual([
      'worktree:running',
      'worktree:done',
      'migrate:running',
      'migrate:failed:php exited with code 1',
    ]);
  });

  it('cancels the running step and runs nothing after it', async () => {
    const { progress, hooks } = record();
    const controller = new AbortController();
    const slow: RunStep = {
      id: 'vendor',
      run: (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('killed')));
          controller.abort();
        }),
    };
    expect(await runSteps([slow, done('start')], hooks, controller.signal)).toEqual({
      outcome: 'cancelled',
      step: 'vendor',
    });
    expect(progress).toEqual(['vendor:running', 'vendor:failed:Cancelled']);
  });
});

describe('step details', () => {
  it('keeps the core’s message, redacts URL credentials and caps the length', () => {
    expect(stepDetail(suiteError('TOOL_FAILED', 'git fetch https://ana:ghp_x@github.com/a/b failed'))).toBe(
      'git fetch https://***@github.com/a/b failed',
    );
    expect(stepDetail(new Error('raw output: password=x'))).toBe('The step failed');
    expect(stepDetail(suiteError('INTERNAL', 'x'.repeat(5000)))).toHaveLength(4096);
  });
});
