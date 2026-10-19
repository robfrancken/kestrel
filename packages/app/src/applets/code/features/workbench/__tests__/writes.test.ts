import { CODE_APPLY_WINDOW_MS } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useRunsStore } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  click,
  mountCode,
  openMenu,
  openScratchpad,
  settle,
  shownLevel,
  until,
  waitFor,
  watchParams,
  watchToasts,
  type TestApp,
} from './helpers';

// Code C8a task 5, Review Focus 4: the Writes tab, and Apply only doing what was reviewed. Apply is offered only for a
// Dry run that finished ok with writes; it names the environment, warns that side effects happen again, shows the dry
// run's age and turns into Dry-run again past the apply window; it sends only `{ runId }`, and its run lands in the
// same tab. An Apply whose writes don't match shows both summaries.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const DELETE = "User::where('email', 'linus@example.test')->delete();";
const tabId = (): string => useWorkbenchTabsStore().activeId ?? '';
const finished = (): boolean => useRunsStore().current(tabId())?.finished != null;

/** Runs `code` in `orders` on `environment` at `level`, approving the ladder's dialog when it asks. */
async function runAt(code: string, environment: string, level: 'dryRun' | 'write'): Promise<void> {
  const tab = useWorkbenchTabsStore().active;
  if (tab) useScratchpadsStore().editCode(tab.ref, code);
  await openMenu('code.target.trigger');
  await click(`code.target.environment.${environment}`);
  await settle(20);
  await click(`code.level.${level}`);
  await until(() => shownLevel() === level);
  const before = useRunsStore().current(tabId())?.runId;
  await click('code.toolbar.run');
  if (environment !== 'local') await click('projects.confirm.run');
  await until(() => useRunsStore().current(tabId())?.runId !== before && finished());
}

describe('the Writes tab', () => {
  it('lists what a Dry run would change, and offers Apply to its environment', async () => {
    app = await mountCode();
    await openScratchpad(app, 'orders');
    await runAt(DELETE, 'production', 'dryRun');
    await click('code.output.tab.writes');
    expect(byTestId('code.output.tab.writes')?.textContent).toBe('Writes (1)');
    expect((await waitFor('code.writes.0.text')).textContent).toBe('would delete 1 row in users');
    expect(byTestId('code.writes.state')?.textContent).toBe('Dry run, rolled back');
    expect(byTestId('code.apply.warning')?.textContent).toContain('happen again');
    expect(byTestId('code.apply')?.textContent).toContain('Apply to Production…');
    expect(byTestId('code.apply.age')?.textContent).toMatch(/^dry run /);
    expect(byTestId('code.status.rolledBack')).not.toBeNull();
  });

  it('words a Write run in the past tense and offers no Apply', async () => {
    app = await mountCode();
    await openScratchpad(app, 'orders');
    await runAt(DELETE, 'local', 'write');
    await click('code.output.tab.writes');
    expect((await waitFor('code.writes.0.text')).textContent).toBe('deleted 1 row in users');
    expect(byTestId('code.apply')).toBeNull();
    expect(byTestId('code.apply.warning')).toBeNull();
  });

  it('has no Writes tab when the run wrote nothing', async () => {
    app = await mountCode();
    await openScratchpad(app, 'orders');
    await runAt('return 1;', 'local', 'dryRun');
    expect(byTestId('code.output.tab.writes')).toBeNull();
  });

  it('turns Apply into Dry-run again once the apply window has passed', async () => {
    app = await mountCode();
    await openScratchpad(app, 'orders');
    await runAt(DELETE, 'production', 'dryRun');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + CODE_APPLY_WINDOW_MS + 60_000);
    // The tab shows the age as of when it opens.
    await click('code.output.tab.writes');
    expect(await waitFor('code.apply.again')).not.toBeNull();
    expect(byTestId('code.apply')).toBeNull();
    // Dry-run again runs where the chip points: once it points elsewhere, it's no longer offered here.
    await openMenu('code.target.trigger');
    await click('code.target.environment.local');
    await until(() => byTestId('code.apply.again') === null);
  });
});

describe('Apply', () => {
  it('sends only the dry run’s id, and its run lands in the same tab, applied', async () => {
    app = await mountCode();
    const applied = watchParams(app, 'code.apply');
    await openScratchpad(app, 'orders');
    await runAt(DELETE, 'production', 'dryRun');
    const dryRun = useRunsStore().current(tabId());
    await click('code.output.tab.writes');
    await click('code.apply');
    await click('projects.confirm.run');
    await until(() => useRunsStore().current(tabId())?.level === 'apply' && finished());
    expect(applied).toEqual([{ runId: dryRun?.runId }]);
    const apply = useRunsStore().current(tabId());
    expect(apply?.applyOf).toBe(dryRun?.runId);
    expect(apply?.finished?.outcome).toBe('ok');
    expect((await waitFor('code.status.applied')).textContent).toBe('applied');
    expect(byTestId('code.status.level')?.textContent).toBe('Apply');
    await click('code.output.tab.writes');
    expect((await waitFor('code.writes.0.text')).textContent).toBe('deleted 1 row in users');
    expect(byTestId('code.apply')).toBeNull();
  });

  it('shows what the dry run wrote against what the Apply wrote when they differ', async () => {
    app = await mountCode();
    await openScratchpad(app, 'orders');
    // The mock's drifting dry run: its Apply deletes two rows.
    await runAt(`${DELETE} // drift`, 'production', 'dryRun');
    await click('code.output.tab.writes');
    await click('code.apply');
    await click('projects.confirm.run');
    await until(() => useRunsStore().current(tabId())?.level === 'apply' && finished());
    expect(useRunsStore().current(tabId())?.finished?.outcome).toBe('failed');
    expect((await waitFor('code.status.notApplied')).textContent).toBe('not applied');
    expect(byTestId('code.result.failure')?.textContent).toContain('Nothing was applied');
    await click('code.output.tab.writes');
    expect((await waitFor('code.writes.mismatch')).textContent).toContain('didn’t match');
    expect(byTestId('code.writes.expected')?.textContent).toContain('would delete 1 row in users');
    // The Apply did make its writes before they were rolled back: they read in the past tense.
    expect(byTestId('code.writes.actual')?.textContent).toContain('The Apply, rolled back');
    expect(byTestId('code.writes.actual')?.textContent).toContain('deleted 2 rows in users');
  });

  it('leaves the dry run on screen with an info toast when the approval is cancelled', async () => {
    app = await mountCode();
    await openScratchpad(app, 'orders');
    await runAt(DELETE, 'production', 'dryRun');
    const dryRun = useRunsStore().current(tabId());
    const toasts = watchToasts(app);
    await click('code.output.tab.writes');
    await click('code.apply');
    await click('projects.confirm.cancel');
    await settle(50);
    expect(useRunsStore().current(tabId())).toBe(dryRun);
    expect(byTestId('code.apply')).not.toBeNull();
    expect(toasts).toEqual([{ kind: 'info', title: 'The run was cancelled' }]);
  });
});
