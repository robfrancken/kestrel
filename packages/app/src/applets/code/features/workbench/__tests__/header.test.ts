import { afterEach, describe, expect, it, vi } from 'vitest';

import { useRunsStore } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  chooseLevel,
  chooseTarget,
  click,
  mountCode,
  openScratchpad,
  plainPhpProject,
  settle,
  showCode,
  shownLevel,
  targetText,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// UI design pass, UI-5 (boards "ComRun" and "ComTarget"): the scratchpad's header says where it runs as a sentence
// with Change, the level is a "Changes to data" select, the place dialog offers radio cards with one sentence each,
// the result tabs are quiet and the status line is a sentence, and the sidebar reads Mine, Shared in the Project folder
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
  // UI design pass v2, board "ComRun": the name with its language and owner chips, then "Runs in" and a pill naming the
  // target, which the whole sentence describes for screen readers.
  it('titles the page with the scratchpad, its chips, and a "Runs in" pill that opens the place dialog', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const header = await waitFor('code.header');
    expect(header.querySelector('h1')?.textContent).toContain('users');
    expect(byTestId('code.header.language')?.textContent?.trim()).toBe('PHP');
    expect(byTestId('code.header.owner')?.textContent?.trim()).toBe('Mine');
    await until(() => targetText().includes('in Docker (laravel.test)'));
    expect(byTestId('code.target.name')?.textContent).toBe('shop');
    expect(byTestId('code.target.detail')?.textContent).toContain('Local');
    expect(byTestId('code.target.detail')?.textContent).toContain('Docker');
    expect(byTestId('code.target.trigger')?.getAttribute('aria-label')).toBe('Change where users runs');
    await click('code.target.trigger');
    await waitFor('code.target.dialog');
  });

  // Hunt 7, call 8: the local environment's sentence reads naturally ("…, in Local for blog." read oddly).
  it('says where a local environment runs in a natural sentence', async () => {
    app = await mountCode();
    const blog = await plainPhpProject(app);
    app.shell.workspace.setActiveProject({ projectId: blog, environmentKey: 'local' });
    await settle(50);
    await showCode(app);
    await app.shell.commands.execute('code.newScratchpad');
    // The Project's name arrives after the target: wait for it.
    await until(() => targetText().includes('for blog'));
    expect(targetText()).toContain('Runs on this computer for blog, in its Local environment.');
  });

  it('labels the level "Changes to data", with the three answers', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const group = (await waitFor('code.level.group')).querySelector('[role="radiogroup"]')!;
    const label = group.getAttribute('aria-labelledby') ?? '';
    expect(document.getElementById(label)?.textContent?.trim()).toBe('Changes to data');
    const segments = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(segments.map((segment) => [segment.dataset['testid'], segment.textContent?.trim()])).toEqual([
      ['code.level.write', 'Kept'],
      ['code.level.dryRun', 'Rolled back'],
      ['code.level.readOnly', 'Blocked'],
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
    // UI design pass v2, board ComTarget: where changes ask first, a badge says so.
    await until(() => byTestId('code.target.environment.production.asksFirst') !== null);
    expect(byTestId('code.target.environment.production.asksFirst')?.textContent?.trim()).toBe(
      'Asks before changes',
    );
    expect(byTestId('code.target.environment.production.help')?.textContent).toContain('over SSH');
    expect(byTestId('code.target.environment.local.asksFirst')).toBeNull();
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

  // The folder card's line is a sentence until a folder is chosen, then that folder's path. Only the path may break
  // anywhere: the sentence broke mid-word ("…runs with wh / at's in it").
  it('lets a chosen folder’s path break anywhere, and the folder card’s sentence only between words', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await until(() => targetText().includes('laravel.test'));
    await click('code.target.trigger');
    const sentence = await waitFor('code.target.folder.help');
    expect(sentence.textContent).toContain('Pick a folder');
    // The kit's radio card holds the line; the text's own span decides where it breaks.
    expect(sentence.querySelector('.break-all')).toBeNull();
    await click('code.target.cancel');
    await until(() => byTestId('code.target.dialog') === null);

    vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValueOnce('/Users/dev/Code/blog');
    await chooseTarget('code.target.folder');
    await click('code.target.trigger');
    const path = await waitFor('code.target.folder.help');
    expect(path.textContent).toBe('/Users/dev/Code/blog');
    expect(path.querySelector('.break-all')?.textContent).toBe('/Users/dev/Code/blog');
  });
});

describe('the run’s output', () => {
  // UI design pass v2, board "ComRun": a tile and the outcome in one word, then badges for the time, the queries and the
  // data; segmented tabs with counts.
  it('has segmented tabs with counts, and says how the run went in a word and badges', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await click('code.toolbar.run');
    await until(finished);
    const summary = await waitFor('code.status.summary');
    expect(byTestId('code.status.outcome')?.textContent).toBe('Finished');
    expect(byTestId('code.status.outcome')?.getAttribute('data-outcome')).toBe('ok');
    expect(byTestId('code.status.duration')?.textContent?.trim()).toMatch(/ms$/);
    // users only reads: its Write run kept no change.
    expect(byTestId('code.status.unchanged')?.textContent?.trim()).toBe('Nothing changed');
    expect(summary.getAttribute('role')).toBe('status');
    expect(byTestId('code.output.tab.queries')?.textContent?.trim()).toMatch(/^Queries \d+$/);

    await chooseLevel('readOnly');
    const before = useRunsStore().current(shownTab()?.id ?? '')?.runId;
    await click('code.toolbar.run');
    await until(() => useRunsStore().current(shownTab()?.id ?? '')?.runId !== before && finished());
    await until(() => (byTestId('code.status.summary')?.textContent ?? '').endsWith('Nothing changed'));
    expect(byTestId('code.status.unchanged')).not.toBeNull();
  });

  // The hunt of 2026-11-20, C2: "Changes kept" only for a run that wrote, as Past runs says it.
  it('says Changes kept only for a run that wrote, and Past runs agrees', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const runs: Record<string, string> = {};
    const run = async (name: string, code: string): Promise<void> => {
      const tab = shownTab();
      if (tab) useScratchpadsStore().editCode(tab.ref, code);
      const before = useRunsStore().current(tab?.id ?? '')?.runId;
      await click('code.toolbar.run');
      await until(() => useRunsStore().current(tab?.id ?? '')?.runId !== before && finished());
      runs[name] = useRunsStore().current(tab?.id ?? '')?.runId ?? '';
      await waitFor('code.status.summary');
    };
    const ending = (): string[] =>
      ['kept', 'unchanged'].filter((each) => byTestId(`code.status.${each}`) !== null);

    await run('wrote', "User::where('email', 'linus@example.test')->delete();");
    expect(ending()).toEqual(['kept']);
    await run('threw', "throw new RuntimeException('Boom');");
    expect(byTestId('code.status.outcome')?.getAttribute('data-outcome')).toBe('exception');
    expect(ending()).toEqual([]);
    await chooseTarget('code.target.none');
    await run('plain', 'return 1;');
    expect(ending()).toEqual(['unchanged']);

    await click('code.sidebar.runLog');
    const row = async (name: string): Promise<string> =>
      (await waitFor(`code.pastRuns.run.${runs[name] ?? ''}`)).textContent ?? '';
    expect(await row('wrote')).toContain('Changed 1');
    expect(await row('threw')).toContain('Error');
    expect(await row('plain')).toContain('Nothing changed');
  });
});

describe('the scratchpads list', () => {
  it('reads Mine, Shared in the Project, and History’s Past runs, with New scratchpad at the bottom', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const heading = (section: string): string =>
      byTestId(`code.sidebar.section.${section}`)?.querySelector('h3')?.textContent?.trim() ?? '';
    expect(heading('project')).toBe('Mine');
    await until(() => heading('shared') === 'Shared in shop');
    expect(heading('history')).toBe('History');
    expect(byTestId('code.sidebar.runLog')?.textContent?.trim()).toBe('Past runs');
    expect(byTestId('code.sidebar.new')?.textContent?.trim()).toBe('New scratchpad');
  });
});
