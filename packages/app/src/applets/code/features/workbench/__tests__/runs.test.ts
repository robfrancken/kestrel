import type { RpcMessage } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runParams } from '../composables/target';
import { useRunsStore, type CodeRunParams, type RunRecord } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';
import {
  byTestId,
  chooseLevel,
  chooseTarget,
  click,
  mountCode,
  openScratchpad,
  plainPhpProject,
  PROJECT_IDS,
  settle,
  showCode,
  shownLevel,
  targetText,
  type TestApp,
  until,
  waitFor,
  watchParams,
  watchToasts,
} from './helpers';

// Run-code C4 task 2, Review Focus 2: run events are routed by runId to the tab that started the run, a newer run in
// the same tab hides the older one's remaining events, and each scratchpad keeps its last 20 finished runs. Code C8a
// task 4, Review Focus 3: a run names its level, and a Write the environment refuses without a dry run says so.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const NONE: TargetChoice = { kind: 'none' };
const params = (code: string): CodeRunParams => ({ code, level: 'write' });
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

  it('shows only the newer run when a tab runs again before the first finishes', async () => {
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
    // The first run's events still reached its own record.
    expect(first?.output.queries).toHaveLength(3);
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
    expect(runs.current('tab-2')?.output.result).toEqual({ type: 'int', value: '2' });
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
      { code: 'return 1;', projectId: PROJECT_IDS.shop, environmentKey: 'production', level: 'readOnly' },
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

describe('what Run sends', () => {
  const personal = { source: 'personal', scratchpadId: 'p1' } as const;
  const shared = { source: 'shared', projectId: 'shop', fileName: 'top-customers.php' } as const;
  const production: TargetChoice = { kind: 'environment', projectId: 'shop', environmentKey: 'production' };
  const folder: TargetChoice = { kind: 'folder', path: '/tmp/app' };

  it('names the level, never the rollback flag', () => {
    for (const level of ['readOnly', 'dryRun', 'write'] as const)
      expect(runParams('x', personal, production, level)).toEqual({
        code: 'x',
        level,
        scratchpadId: 'p1',
        projectId: 'shop',
        environmentKey: 'production',
      });
  });

  it("names a shared scratchpad's file with its Project, and leaves it out where there is no Project to send", () => {
    expect(runParams('x', shared, production, 'write')).toEqual({
      code: 'x',
      level: 'write',
      projectId: 'shop',
      environmentKey: 'production',
      sharedFileName: 'top-customers.php',
    });
    expect(runParams('x', shared, folder, 'write')).toEqual({
      code: 'x',
      level: 'write',
      target: { kind: 'local', path: '/tmp/app' },
      projectId: 'shop',
      sharedFileName: 'top-customers.php',
    });
    expect(runParams('x', shared, { ...production, projectId: 'blog' }, 'write')).not.toHaveProperty(
      'sharedFileName',
    );
    expect(runParams('x', shared, { kind: 'none' }, 'write')).toEqual({ code: 'x', level: 'write' });
  });

  // Local sites design §6.3: a branch site's "Tinker here" runs in the site, by its id, never as an environment.
  it('sends a site target by its id, with a shared file’s Project and name', () => {
    const site: TargetChoice = { kind: 'site', siteId: 'site-7' };
    expect(runParams('x', personal, site, 'dryRun')).toEqual({
      code: 'x',
      level: 'dryRun',
      scratchpadId: 'p1',
      target: { kind: 'site', siteId: 'site-7' },
    });
    expect(runParams('x', shared, site, 'write')).toEqual({
      code: 'x',
      level: 'write',
      target: { kind: 'site', siteId: 'site-7' },
      projectId: 'shop',
      sharedFileName: 'top-customers.php',
    });
  });

  it('sends a shared tab as its Project and file name', async () => {
    app = await mountCode();
    const sent = watchParams(app, 'code.run');
    await showCode(app);
    await click('code.sidebar.shared.top-customers.php');
    await waitFor('code.toolbar');
    await click('code.toolbar.run');
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      sharedFileName: 'top-customers.php',
      level: 'write',
    });
    expect(sent[0]).not.toHaveProperty('scratchpadId');
  });
});

describe('a run that couldn’t start', () => {
  it('says why in the tab’s notice, not a toast, until the next run (UI-14)', async () => {
    app = await mountCode();
    const toasts = watchToasts(app);
    await openScratchpad(app, 'orders');
    // The core refuses the next code.run: its params arrive broken, so it fails validation.
    const transport = app.transport();
    const send = transport.send.bind(transport);
    let broken = false;
    transport.send = (message: RpcMessage) => {
      if (!broken && message.t === 'req' && message.method === 'code.run') {
        broken = true;
        send({ ...message, params: { level: 'nope' } });
      } else send(message);
    };
    await click('code.toolbar.run');
    const notice = await waitFor('code.refusal');
    expect(notice.textContent).toContain('The run couldn’t start: ');
    expect(notice.closest('[data-slot="notice"]')?.getAttribute('data-tone')).toBe('failed');
    expect(byTestId('code.refusal.dryRun')).toBeNull();
    expect(toasts).toEqual([]);
    await click('code.toolbar.run');
    await until(() => byTestId('code.refusal') === null);
  });
});

describe('a Write the environment needs a dry run for', () => {
  async function writeOnProduction(): Promise<string> {
    await chooseTarget('code.target.environment.production');
    await until(() => shownLevel() === 'readOnly');
    await chooseLevel('write');
    await until(() => shownLevel() === 'write');
    await click('code.toolbar.run');
    return useWorkbenchTabsStore().activeId ?? '';
  }

  it('leaves the tab idle and says so, and Dry run switches the level and runs', async () => {
    app = await mountCode();
    const toasts = watchToasts(app);
    const sent = watchParams(app, 'code.run');
    await openScratchpad(app, 'orders');
    const tabId = await writeOnProduction();
    const refusal = await waitFor('code.refusal');
    expect(refusal.textContent).toContain('This environment needs a dry run first.');
    expect(useRunsStore().current(tabId)).toBeNull();
    expect(useRunsStore().running(tabId)).toBe(false);
    expect(toasts).toEqual([]);
    await click('code.refusal.dryRun');
    await until(() => shownLevel() === 'dryRun');
    await click('projects.confirm.run');
    await until(() => useRunsStore().current(tabId)?.level === 'dryRun');
    expect(sent.at(-1)).toMatchObject({ environmentKey: 'production', level: 'dryRun' });
    expect(byTestId('code.refusal')).toBeNull();
  });

  it('says plain PHP has no dry run, and offers none', async () => {
    app = await mountCode();
    // blog's folder isn't a Laravel app, and its production runs locally: plain PHP, so only Write.
    const blog = await plainPhpProject(app);
    app.shell.workspace.setActiveProject({ projectId: blog, environmentKey: 'local' });
    await settle(50);
    await showCode(app);
    await app.shell.commands.execute('code.newScratchpad');
    await until(() => shownLevel() === 'write');
    const tab = useWorkbenchTabsStore().active;
    if (tab) useScratchpadsStore().editCode(tab.ref, "echo 'hi';");
    await chooseTarget('code.target.environment.production');
    await until(() => targetText().includes('Production'));
    await settle(50);
    expect(shownLevel()).toBe('write');
    await click('code.toolbar.run');
    const refusal = await waitFor('code.refusal');
    expect(refusal.textContent).toContain('plain PHP has no dry run');
    expect(byTestId('code.refusal.dryRun')).toBeNull();
    expect(useRunsStore().current(tab?.id ?? '')).toBeNull();
  });
});
