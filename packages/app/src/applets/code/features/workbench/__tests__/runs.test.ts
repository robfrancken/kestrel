import { afterEach, describe, expect, it, vi } from 'vitest';

import { useRunsStore, type CodeRunParams, type RunRecord } from '../stores/runs';
import type { TargetChoice } from '../stores/targets';
import { click, mountCode, PROJECT_IDS, settle, until, waitFor, watchToasts, type TestApp } from './helpers';

// Run-code C4 task 2, Review Focus 2: run events are routed by runId to the tab that started the run, a newer run in
// the same tab hides the older one's remaining events, and each scratchpad keeps its last 20 finished runs.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const NONE: TargetChoice = { kind: 'none' };
const params = (code: string): CodeRunParams => ({ code, rollback: false });
const meta = (scratchpad = 'personal:a') => ({ scratchpad, target: NONE });
const finished = (record: RunRecord | null | undefined): boolean => record?.finished != null;

describe('runs', () => {
  it("collects a run's events and its outcome for the tab that started it", async () => {
    app = await mountCode();
    const runs = useRunsStore();
    await runs.run('tab-1', params('User::latest()->first();'), meta());
    expect(runs.running('tab-1')).toBe(true);
    await until(() => finished(runs.current('tab-1')));
    const record = runs.current('tab-1');
    expect(record?.finished?.outcome).toBe('ok');
    expect(record?.output.queries).toHaveLength(3);
    expect(record?.output.dumps).toHaveLength(1);
    expect(record?.output.output).toEqual([{ stream: 'stdout', text: 'Loaded 1 user\n' }]);
    expect(record?.output.result).toMatchObject({ type: 'model', class: 'App\\Models\\User' });
    expect(record?.output.php).toBe('8.3.12');
    expect(runs.running('tab-1')).toBe(false);
    expect(runs.current('tab-2')).toBeNull();
  });

  it('shows only the newer run when a tab runs again before the first finishes, and keeps both in history', async () => {
    app = await mountCode();
    const runs = useRunsStore();
    await runs.run('tab-1', params('User::latest()->first();'), meta());
    const first = runs.current('tab-1');
    await runs.run('tab-1', params('return 2;'), meta());
    const second = runs.current('tab-1');
    expect(second?.runId).not.toBe(first?.runId);
    await until(() => finished(first) && finished(second));
    expect(runs.current('tab-1')).toBe(second);
    expect(second?.output.result).toEqual({ type: 'int', value: '2' });
    expect(second?.output.queries).toEqual([]);
    expect(second?.events.some((event) => event.type === 'query')).toBe(false);
    // The first run's events still reached its own record, for its history entry.
    expect(first?.output.queries).toHaveLength(3);
    expect(
      runs
        .history('personal:a')
        .map((r) => r.runId)
        .sort(),
    ).toEqual([first?.runId, second?.runId].sort());
  });

  it('keeps a run another tab started out of this tab', async () => {
    app = await mountCode();
    const runs = useRunsStore();
    await runs.run('tab-1', params('return 1;'), meta());
    await until(() => finished(runs.current('tab-1')));
    expect(runs.current('tab-2')).toBeNull();
    await runs.run('tab-2', params('return 2;'), meta('personal:b'));
    await until(() => finished(runs.current('tab-2')));
    expect(runs.current('tab-1')?.output.result).toEqual({ type: 'int', value: '1' });
    expect(runs.history('personal:a')).toHaveLength(1);
    expect(runs.history('personal:b')).toHaveLength(1);
  });

  it('keeps the last 20 finished runs of a scratchpad, newest first', async () => {
    app = await mountCode();
    const runs = useRunsStore();
    for (let n = 1; n <= 22; n++) {
      await runs.run('tab-1', params(`return ${n};`), meta());
      await until(() => finished(runs.current('tab-1')));
    }
    const history = runs.history('personal:a');
    expect(history).toHaveLength(20);
    expect(history[0]?.output.result).toEqual({ type: 'int', value: '22' });
    expect(history[19]?.output.result).toEqual({ type: 'int', value: '3' });
  });

  it('cancels the running run of a tab', async () => {
    app = await mountCode();
    const runs = useRunsStore();
    await runs.run('tab-1', params('sleep(60);'), meta());
    await until(() => (runs.current('tab-1')?.events.length ?? 0) > 0);
    await runs.cancel('tab-1');
    await until(() => finished(runs.current('tab-1')));
    expect(runs.current('tab-1')?.finished?.outcome).toBe('cancelled');
  });

  it('lets Cancel end a run the core lost when it restarted', async () => {
    app = await mountCode();
    const runs = useRunsStore();
    await runs.run('tab-1', params('sleep(60);'), meta());
    await until(() => (runs.current('tab-1')?.events.length ?? 0) > 0);
    // The core restarts: the mock drops this window's runs, and no code.run.finished ever comes.
    app.transport().close();
    await until(() => app?.shell.core.status.value === 'ready');
    expect(runs.running('tab-1')).toBe(true);
    await runs.cancel('tab-1');
    expect(runs.running('tab-1')).toBe(false);
    expect(runs.current('tab-1')?.finished?.outcome).toBe('cancelled');
    expect(runs.history('personal:a')).toHaveLength(1);
  });

  it('leaves the tab idle with an info toast when the confirmation is cancelled', async () => {
    app = await mountCode();
    const runs = useRunsStore();
    const toasts = watchToasts(app);
    const production: TargetChoice = {
      kind: 'environment',
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
    };
    const started = runs.run(
      'tab-1',
      { code: 'return 1;', projectId: PROJECT_IDS.shop, environmentKey: 'production', rollback: true },
      { scratchpad: 'personal:a', target: production },
    );
    await waitFor('projects.confirm');
    expect(runs.starting('tab-1')).toBe(true);
    await click('projects.confirm.cancel');
    await started;
    await settle();
    expect(runs.starting('tab-1')).toBe(false);
    expect(runs.current('tab-1')).toBeNull();
    expect(toasts).toEqual([{ kind: 'info', title: 'The run was cancelled' }]);
  });
});
