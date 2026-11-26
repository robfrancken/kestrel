import { undo } from '@codemirror/commands';
import { suiteError } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { memoryStorage } from '#app/shell/__tests__/harness';
import { useHistoryStore } from '../stores/history';
import { useRunsStore } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  click,
  editorView,
  mountCode,
  openMenu,
  openScratchpad,
  PROJECT_IDS,
  settle,
  showCode,
  until,
  waitFor,
  watchParams,
  watchToasts,
  type TestApp,
} from './helpers';

// Query-lens design §6.1–§6.3, C8b Tasks 4–6: the History panel over the core's stored runs (the mock's `code` scenario
// seeds two runs of users, whose results are 3 and then 2), View, Compare…, Restore code, Copy and Save as Markdown,
// Delete and Clear history; code.openRun's run view; Run log; and the two history settings.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const OLDER = 'code-run-seed-users-1';
const NEWER = 'code-run-seed-users-2';
/** The users scratchpad's id, once the list has loaded. */
async function usersId(): Promise<string> {
  const store = useScratchpadsStore();
  await until(() => store.list.personal.some((pad) => pad.name === 'users'));
  return store.list.personal.find((pad) => pad.name === 'users')?.id ?? '';
}

async function openHistory(target: TestApp): Promise<void> {
  await openScratchpad(target, 'users');
  await click('code.output.history');
  await waitFor(`code.history.run.${NEWER}`);
}

/** Runs a menu item of a run in the panel. */
async function runAction(runId: string, action: string): Promise<void> {
  await openMenu(`code.history.run.${runId}.menu`);
  await click(`code.history.run.${runId}.${action}`);
}

const listed = (): string[] =>
  [
    ...document.querySelectorAll('[data-testid="code.history.panel"] li[data-testid^="code.history.run."]'),
  ].map((li) => li.getAttribute('data-testid')?.replace('code.history.run.', '') ?? '');

describe('the History panel', () => {
  it("lists the scratchpad's stored runs, newest first, with their facts", async () => {
    app = await mountCode();
    await openHistory(app);
    expect(listed()).toEqual([NEWER, OLDER]);
    const row = byTestId(`code.history.run.${NEWER}`)?.textContent ?? '';
    for (const part of ['Done', 'Local', 'Write', '42 ms', '1 query']) expect(row).toContain(part);
    expect(byTestId(`code.history.run.${NEWER}.notKept`)).toBeNull();
  });

  it('reads more runs a page at a time, and refreshes after a run of the scratchpad', async () => {
    app = await mountCode();
    const client = app.mock.createClient();
    const scratchpadId = await usersId();
    for (let n = 0; n < 20; n++)
      await client.code.run({
        code: `return ${n};`,
        level: 'write',
        projectId: PROJECT_IDS.shop,
        environmentKey: 'local',
        scratchpadId,
      });
    // The runs finish in the background; the history has them once they have.
    for (let tries = 0; ; tries++) {
      const { runs } = await client.code.history.list({
        scratchpad: { source: 'personal', scratchpadId },
        limit: 100,
      });
      if (runs.length === 22) break;
      if (tries > 500) throw new Error('the runs never finished');
      await settle(20);
    }
    await openScratchpad(app, 'users');
    await click('code.output.history');
    await until(() => listed().length === 20);
    await click('code.history.more');
    await until(() => listed().length === 22);
    expect(byTestId('code.history.more')).toBeNull();
    // A run in this tab shows up first once it finishes; the list starts again from its first page.
    await click('code.toolbar.run');
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    await until(() => {
      const run = useRunsStore().current(tabId);
      return run?.finished != null && listed()[0] === run.runId;
    });
    expect(listed()).toHaveLength(20);
  });

  it("shows a run's output read-only, then the latest again", async () => {
    app = await mountCode();
    await openHistory(app);
    await click(`code.history.run.${OLDER}.view`);
    expect((await waitFor('code.history.viewing')).textContent).toContain('read-only');
    expect(byTestId('code.value.root.summary')?.textContent).toBe('3');
    await click('code.history.latest');
    expect(byTestId('code.history.viewing')).toBeNull();
  });

  it("restores a run's code as one edit that ⌘Z undoes", async () => {
    app = await mountCode();
    await openHistory(app);
    const view = await editorView();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'return 0;' } });
    await settle();
    await runAction(NEWER, 'restore');
    const tab = useWorkbenchTabsStore().active;
    await until(() => view.state.doc.toString() === 'return User::count();');
    expect(useScratchpadsStore().text(tab!.ref)).toBe('return User::count();');
    undo(view);
    await until(() => useScratchpadsStore().text(tab!.ref) === 'return 0;');
  });

  it('stops showing a run deleted while shown', async () => {
    app = await mountCode();
    await openHistory(app);
    await click(`code.history.run.${OLDER}.view`);
    await waitFor('code.history.viewing');
    vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(true);
    await runAction(OLDER, 'delete');
    await until(() => byTestId('code.history.viewing') === null);
  });

  it('deletes a run after asking', async () => {
    app = await mountCode();
    await openHistory(app);
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(true);
    await runAction(OLDER, 'delete');
    await until(() => listed().length === 1);
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ destructive: true });
    await expect(app.mock.createClient().code.history.get({ runId: OLDER })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  // The hunt of 2026-11-20, C1: a tab restored after a relaunch lists its runs. Its saved ref came back as the
  // workspace's reactive proxy, which can't be sent over the port.
  it("lists a restored tab's runs after a reload", async () => {
    const storage = memoryStorage();
    app = await mountCode({ storage });
    await openScratchpad(app, 'users');
    await settle(650);
    app.unmount();
    app = await mountCode({ storage });
    await waitFor('code.toolbar');
    await click('code.output.history');
    await until(() => listed().length > 0 || byTestId('code.history.failed') !== null);
    expect(byTestId('code.history.failed')).toBeNull();
    expect(listed()).toEqual([NEWER, OLDER]);
  });

  // Hunt 7, call 5: after a relaunch a restored tab shows its last kept run (users' newest is NEWER), and the header
  // names the PHP it used.
  it('shows a restored tab’s last kept run after a reload, with its PHP in the header', async () => {
    const storage = memoryStorage();
    app = await mountCode({ storage });
    await openScratchpad(app, 'users');
    await settle(650);
    app.unmount();

    app = await mountCode({ storage });
    await waitFor('code.toolbar');
    const restored = useWorkbenchTabsStore().activeId ?? '';
    await until(() => useRunsStore().current(restored)?.runId === NEWER);
    expect((await waitFor('code.status.outcome')).textContent).toBe('Finished');
    expect(byTestId('code.result.none')).toBeNull();
    const php = useRunsStore().current(restored)?.finished?.php?.version ?? '';
    expect(php).not.toBe('');
    expect(byTestId('code.header.language')?.textContent?.trim()).toBe(`PHP ${php}`);
  });

  it("says when the history couldn't be loaded, and Retry loads it", async () => {
    app = await mountCode();
    vi.spyOn(useHistoryStore(), 'refresh').mockRejectedValueOnce(suiteError('INTERNAL', 'The disk is full.'));
    await openScratchpad(app, 'users');
    await click('code.output.history');
    await waitFor('code.history.failed');
    expect(byTestId('code.history.empty')).toBeNull();
    await click('code.history.retry');
    await waitFor(`code.history.run.${NEWER}`);
    expect(byTestId('code.history.failed')).toBeNull();
  });

  it('clears the history after a destructive confirm that names the timeline excerpt', async () => {
    app = await mountCode();
    await openHistory(app);
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(true);
    await click('code.history.clear');
    await waitFor('code.history.empty');
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ destructive: true });
    expect(confirm.mock.calls[0]?.[0].message).toContain('first 2 KB of their code');
    const scratchpad = { source: 'personal', scratchpadId: await usersId() } as const;
    const { runs } = await app.mock.createClient().code.history.list({ scratchpad });
    expect(runs).toEqual([]);
  });

  it('keeps everything when Clear history is cancelled', async () => {
    app = await mountCode();
    await openHistory(app);
    vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(false);
    await click('code.history.clear');
    await settle(20);
    expect(listed()).toEqual([NEWER, OLDER]);
  });
});

describe('comparing runs', () => {
  it('compares a run with the one before it: the result went from 3 to 2', async () => {
    app = await mountCode();
    await openHistory(app);
    await runAction(NEWER, 'compare');
    const changed = await waitFor('code.diff.result.root');
    expect(changed.getAttribute('data-kind')).toBe('changed');
    expect(changed.textContent?.replace(/\s+/g, '')).toBe('3→becomes2');
    expect((byTestId('code.diff.before') as HTMLSelectElement).value).toBe(OLDER);
    expect(byTestId('code.diff.code.lines.same')).not.toBeNull();
    expect(byTestId('code.diff.queries')?.textContent).toContain('The same queries ran');
    await click('code.diff.close');
    expect(byTestId('code.diff')).toBeNull();
  });
});

describe('Markdown', () => {
  it('copies a run as Markdown', async () => {
    app = await mountCode();
    const write = vi.spyOn(app.shell.featureContext.platform.clipboard, 'writeText').mockResolvedValue();
    const toasts = watchToasts(app);
    await openHistory(app);
    await runAction(NEWER, 'copyMarkdown');
    await until(() => write.mock.calls.length > 0);
    const markdown = write.mock.calls[0]?.[0] ?? '';
    expect(markdown).toMatch(/^# users · /);
    expect(markdown).toContain('```php\nreturn User::count();\n```');
    expect(markdown).toContain('1 query · 0.4 ms');
    expect(toasts).toContainEqual({ kind: 'success', title: 'Copied the run as Markdown' });
  });

  it('saves a run as Markdown where the user chooses, and does nothing when cancelled', async () => {
    app = await mountCode();
    const exports = watchParams(app, 'code.exportMarkdown');
    const prompt = vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValueOnce(null);
    await openHistory(app);
    await runAction(NEWER, 'saveMarkdown');
    await settle(20);
    expect(exports).toEqual([]);
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      initial: expect.stringMatching(/^users-\d{4}-.*\.md$/) as string,
    });
    prompt.mockResolvedValueOnce('/Users/dev/Notes/users.md');
    await runAction(NEWER, 'saveMarkdown');
    await until(() => exports.length > 0);
    expect(exports[0]).toMatchObject({
      path: '/Users/dev/Notes/users.md',
      markdown: expect.stringContaining('```php') as string,
    });
  });

  it("uses main's save dialog in the desktop app, and names a failed save", async () => {
    app = await mountCode();
    const platform = app.shell.featureContext.platform as { isElectron: boolean };
    Object.defineProperty(platform, 'isElectron', { value: true, configurable: true });
    const saveFile = vi
      .spyOn(app.shell.featureContext.platform, 'saveFile')
      .mockResolvedValue('/nope/missing/users.md');
    const toasts = watchToasts(app);
    await openHistory(app);
    await runAction(NEWER, 'saveMarkdown');
    await until(() => toasts.some((toast) => toast.kind === 'error'));
    // The core writes only the path picked here (review of #102).
    expect(saveFile.mock.calls[0]?.[0]).toMatchObject({
      filters: [{ name: 'Markdown', extensions: ['md'] }],
      grant: true,
    });
    expect(toasts).toContainEqual(
      expect.objectContaining({ kind: 'error', title: 'The Markdown couldn’t be saved' }),
    );
  });
});

describe('the run view', () => {
  it('says a run is gone once its history is cleared, though it was opened before', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const scratchpad = useWorkbenchTabsStore().active!.ref;
    await app.shell.commands.execute('code.openRun', { runId: OLDER });
    await waitFor('code.runView.banner');
    await useHistoryStore().clear(scratchpad);
    expect(await waitFor('code.runView.missing')).not.toBeNull();
    expect(byTestId('code.runView.banner')).toBeNull();
  });

  it('keeps the last 200 opened runs, and fetches an older one again', async () => {
    app = await mountCode();
    await showCode(app);
    const history = useHistoryStore();
    const gets = watchParams(app, 'code.history.get');
    await history.get(OLDER);
    // 200 more asked at once: the oldest goes as soon as there are 201.
    await Promise.allSettled(Array.from({ length: 200 }, (_, n) => history.get(`missing-${n}`)));
    await history.get(NEWER);
    await history.get(NEWER);
    await history.get(OLDER);
    // NEWER once (then cached); OLDER twice: 200 others pushed it out.
    expect(gets.filter((params) => (params as { runId: string }).runId === NEWER)).toHaveLength(1);
    expect(gets.filter((params) => (params as { runId: string }).runId === OLDER)).toHaveLength(2);
  });

  it('opens a stored run in a tab of its own, with its code and output, and Open as scratchpad', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await app.shell.commands.execute('code.openRun', { runId: OLDER });
    expect((await waitFor('code.runView.banner')).textContent).toContain('read-only');
    // Its code can't be edited, but the keyboard still reaches it (axe scrollable-region-focusable), as the
    // scratchpad's editor does.
    const content = (): Element | null => document.querySelector('[data-testid="code.runView"] .cm-content');
    await until(() => content() !== null);
    expect(content()?.getAttribute('contenteditable')).toBe('false');
    expect(content()?.getAttribute('tabindex')).toBe('0');
    expect(document.querySelector('[data-testid="code.editor"] .cm-content')?.getAttribute('tabindex')).toBe(
      '0',
    );
    await waitFor('code.value.root.summary');
    expect(byTestId('code.value.root.summary')?.textContent).toBe('3');
    expect(useWorkbenchTabsStore().activeRun?.runId).toBe(OLDER);
    await click('code.runView.openAsScratchpad');
    await until(() => useWorkbenchTabsStore().active?.title === 'Scratchpad 1');
    const tab = useWorkbenchTabsStore().active!;
    expect(useScratchpadsStore().text(tab.ref)).toBe('return User::count();');
    expect(
      useScratchpadsStore().personal(tab.ref.source === 'personal' ? tab.ref.scratchpadId : ''),
    ).toMatchObject({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
    });
  });

  it("says when a run isn't in the history any more, and closes like any tab", async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await app.shell.commands.execute('code.openRun', { runId: 'gone' });
    expect(await waitFor('code.runView.missing')).not.toBeNull();
    const id = useWorkbenchTabsStore().activeId ?? '';
    await app.shell.commands.execute('code.closeTab', { tabId: id });
    expect(useWorkbenchTabsStore().runTabs).toEqual([]);
  });
});

// UI design pass v2, board ComHistory: Past runs is a page of the window's runs; its header keeps the timeline.
describe('Past runs', () => {
  it('lists the window’s runs, opens a stored run, and opens the Project timeline’s code entries', async () => {
    app = await mountCode();
    const execute = vi.spyOn(app.shell.commands, 'execute');
    await openScratchpad(app, 'users');
    await click('code.toolbar.run');
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    await until(() => useRunsStore().current(tabId)?.finished != null);
    await click('code.sidebar.runLog');
    await waitFor('code.pastRuns');
    expect(byTestId('code.sidebar.runLog')?.getAttribute('aria-current')).toBe('true');
    await until(() => document.querySelector('[data-testid^="code.pastRuns.run."]') !== null);
    expect(
      Number(
        byTestId('code.pastRuns.stat.today')?.querySelector('[data-slot="stat-tile-value"]')?.textContent,
      ),
    ).toBeGreaterThan(0);

    await click('code.pastRuns.timeline');
    await until(() => execute.mock.calls.some(([id]) => id === 'shell.openTimeline'));
    expect(execute).toHaveBeenCalledWith('shell.openTimeline', {
      projectId: PROJECT_IDS.shop,
      payload: { filter: { applet: 'code' } },
    });

    document.querySelector<HTMLElement>('[data-testid^="code.pastRuns.run."]')?.click();
    await until(() => byTestId('code.pastRuns') === null && useWorkbenchTabsStore().activeRun !== null);
  });

  // UI bug hunt, findings 5 and 12: no tab reads as selected while Past runs fills the pane, and the open tab leads back;
  // a plain-PHP run is named as the Runs in pill names it, not by the core's label "local".
  it('selects no tab, names a plain-PHP run Plain PHP, and the open tab leads back', async () => {
    app = await mountCode({ project: null });
    await openScratchpad(app, 'scratch');
    await click('code.toolbar.run');
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    await until(() => useRunsStore().current(tabId)?.finished != null);
    await click('code.sidebar.runLog');
    await waitFor('code.pastRuns');
    expect(byTestId(`code.tab.${tabId}`)?.getAttribute('aria-selected')).toBe('false');
    const places = (): string[] =>
      [...document.querySelectorAll('[data-testid^="code.pastRuns.run."][data-testid$=".place"]')].map(
        (chip) => chip.textContent?.trim() ?? '',
      );
    await until(() => places().length > 0);
    expect(places()).toContain('Plain PHP');
    expect(places()).not.toContain('local');

    await click(`code.tab.${tabId}`);
    await until(() => byTestId('code.pastRuns') === null);
    expect(byTestId(`code.tab.${tabId}`)?.getAttribute('aria-selected')).toBe('true');
  });

  // Hunt 7, call 6: a stored run's tab isn't titled like its scratchpad's own tab.
  it('titles a stored run’s tab with its scratchpad and its time', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await click('code.sidebar.runLog');
    const time = (await waitFor(`code.pastRuns.run.${NEWER}.time`)).textContent?.trim() ?? '';
    await click(`code.pastRuns.run.${NEWER}`);
    await until(() => useWorkbenchTabsStore().activeRun !== null);
    expect(useWorkbenchTabsStore().activeRun?.title).toBe(`users · ${time}`);
  });

  // Hunt 7, call 4: History and Past runs name a run's place and its time the same way.
  it('names a run’s place and time as History does', async () => {
    app = await mountCode({ project: null });
    await openScratchpad(app, 'scratch');
    await click('code.toolbar.run');
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    await until(() => useRunsStore().current(tabId)?.finished != null);
    const runId = useRunsStore().current(tabId)?.runId ?? '';
    await click('code.output.history');
    const history = (await waitFor(`code.history.run.${runId}`)).textContent ?? '';
    expect(history).toContain('Plain PHP');
    expect(history).not.toMatch(/\blocal\b/);

    await click('code.sidebar.runLog');
    const time = (await waitFor(`code.pastRuns.run.${runId}.time`)).textContent?.trim() ?? '';
    expect(time).not.toBe('');
    expect(history).toContain(time);
    expect(byTestId(`code.pastRuns.run.${runId}.place`)?.textContent?.trim()).toBe('Plain PHP');
  });

  // UI bug hunt, finding 8: the title bar read only the applet's name while a scratchpad was open.
  it('the title bar names the open scratchpad, then Past runs, and nothing once every tab is closed', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const crumbs = (): string => byTestId('shell.titlebar.breadcrumb')?.textContent ?? '';
    await until(() => crumbs().includes('users'));
    await click('code.sidebar.runLog');
    await until(() => crumbs().includes('Past runs'));
    expect(crumbs()).not.toContain('users');
    await click(`code.tab.${useWorkbenchTabsStore().activeId ?? ''}.close`);
    await waitFor('code.welcome');
    await until(() => !crumbs().includes('users') && !crumbs().includes('Past runs'));
  });

  it('has no timeline button without the shell timeline', async () => {
    app = await mountCode({ without: ['projects'] });
    await openScratchpad(app, 'users');
    await click('code.sidebar.runLog');
    await waitFor('code.pastRuns');
    expect(byTestId('code.pastRuns.timeline')).toBeNull();
  });
});

describe('the history settings', () => {
  it('are in the code section', () => {
    // The feature's own definition: the coverage test renders every section.
    return import('../feature').then(({ default: feature }) => {
      expect(feature.settingsSections?.[0]?.keys).toEqual(
        expect.arrayContaining(['code.history.maxRuns', 'code.history.keepOutput']),
      );
    });
  });
});
