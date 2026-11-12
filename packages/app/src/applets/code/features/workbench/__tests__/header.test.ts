import { afterEach, describe, expect, it, vi } from 'vitest';

import { useRunsStore } from '../stores/runs';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  chooseLevel,
  chooseTarget,
  click,
  mountCode,
  openScratchpad,
  shownLevel,
  targetText,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// UI design pass, UI-5 (boards "ComRun" and "ComTarget"): the scratchpad's header says where it runs as a sentence
// with Change, the level is a "Changes to data" select, the place dialog offers radio cards with one sentence each,
// the result tabs are quiet and the status line is a sentence, and the sidebar reads Mine, Shared in the project folder
// and Past runs.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const shownTab = () => useWorkbenchTabsStore().active;
const finished = (): boolean => useRunsStore().current(shownTab()?.id ?? '')?.finished != null;

describe('the scratchpad header', () => {
  it('titles the page with the scratchpad and says where it runs, with Change', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const header = await waitFor('code.header');
    expect(header.querySelector('h1')?.textContent).toContain('users');
    await until(() => targetText().includes('in Docker (laravel.test)'));
    expect(targetText()).toContain('Local');
    expect(byTestId('code.target.trigger')?.textContent?.trim()).toBe('Change');
  });

  it('labels the level "Changes to data", with the three answers', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const select = (await waitFor('code.level.group')) as HTMLSelectElement;
    expect(document.querySelector(`label[for="${select.id}"]`)?.textContent?.trim()).toBe('Changes to data');
    expect([...select.options].map((option) => [option.value, option.textContent?.trim()])).toEqual([
      ['write', 'Are kept'],
      ['dryRun', 'Are rolled back'],
      ['readOnly', 'Aren’t allowed'],
    ]);
    await chooseLevel('dryRun');
    await until(() => shownLevel() === 'dryRun');
    expect(byTestId('code.toolbar.run')?.textContent).toContain('Run');
  });
});

describe('the place dialog', () => {
  it('offers plain PHP, each environment and a folder as radio cards, with one sentence each', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await until(() => targetText().includes('laravel.test'));
    await click('code.target.trigger');
    const dialog = await waitFor('code.target.dialog');
    expect(dialog.textContent).toContain('Where should users run?');
    const cards = [...dialog.querySelectorAll('[role="radio"]')].map((radio) =>
      radio.getAttribute('data-testid'),
    );
    expect(cards[0]).toBe('code.target.none');
    expect(cards.at(-1)).toBe('code.target.folder');
    expect(cards).toEqual(
      expect.arrayContaining([
        'code.target.environment.local',
        'code.target.environment.staging',
        'code.target.environment.production',
      ]),
    );
    expect(byTestId('code.target.environment.local')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('code.target.environment.local.help')?.textContent).toContain('laravel.test');
    await until(() =>
      (byTestId('code.target.environment.production.help')?.textContent ?? '').includes('ask first'),
    );
    expect(byTestId('code.target.environment.production.help')?.textContent).toContain('over SSH');
    expect(byTestId('code.target.environment.local.help')?.textContent).not.toContain('ask first');
  });

  it('changes nothing until Choose, and Cancel keeps the target', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await until(() => targetText().includes('laravel.test'));
    await click('code.target.trigger');
    await click('code.target.none');
    expect(shownTab()?.target ?? null).toBeNull();
    await click('code.target.cancel');
    await until(() => byTestId('code.target.dialog') === null);
    expect(targetText()).toContain('laravel.test');
    await chooseTarget('code.target.none');
    expect(shownTab()?.target).toEqual({ kind: 'none' });
    await until(() => targetText().includes('plain PHP'));
  });
});

describe('the run’s output', () => {
  it('has quiet tabs with counts, and says how the run went in one sentence', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await click('code.toolbar.run');
    await until(finished);
    const summary = await waitFor('code.status.summary');
    expect(summary.textContent).toMatch(/^Finished in .+ · changes to data were kept$/);
    expect(byTestId('code.status.outcome')?.getAttribute('data-outcome')).toBe('ok');
    expect(byTestId('code.output.tab.queries')?.textContent?.trim()).toMatch(/^Queries \d+$/);

    await chooseLevel('readOnly');
    const before = useRunsStore().current(shownTab()?.id ?? '')?.runId;
    await click('code.toolbar.run');
    await until(() => useRunsStore().current(shownTab()?.id ?? '')?.runId !== before && finished());
    await until(() => (byTestId('code.status.summary')?.textContent ?? '').endsWith('no data was changed'));
    expect(byTestId('code.status.unchanged')).not.toBeNull();
  });
});

describe('the scratchpads list', () => {
  it('reads Mine, Shared in the project folder and Past runs, with New scratchpad at the bottom', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const heading = (section: string): string =>
      byTestId(`code.sidebar.section.${section}`)?.querySelector('h3')?.textContent?.trim() ?? '';
    expect(heading('project')).toBe('Mine');
    expect(heading('shared')).toBe('Shared in the project folder');
    expect(byTestId('code.sidebar.runLog')?.textContent?.trim()).toBe('Past runs');
    expect(byTestId('code.sidebar.new')?.textContent?.trim()).toBe('New scratchpad');
  });
});
