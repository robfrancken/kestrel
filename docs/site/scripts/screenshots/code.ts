import type { Page } from 'playwright';

import { chooseShop, LOCAL_SQLITE, rest, runCommand, USERS_SCRATCHPAD, type Scene } from './harness.ts';

// The code applet: scratchpads, runs and their output, targets, the query lens, the run levels and history (the code/
// pages). Every scene starts on the mock's `code` scenario with shop · Local active, as
// packages/app/test/browser/code.spec.ts does.

/** The users scratchpad's code in the pictures: what the mock's showcase run returns, dumps, prints and queries. */
const SHOWCASE = `$user = User::with('posts')->latest()->first();
$orders = $user->orders()->where('total', '>', 100);

dump(['orders' => $orders->count(), 'active' => true]);

printf("Loaded %d user\\n", 1);

$user;`;

/** Code that throws on line 4: the mock throws whatever a `throw new` names. */
const THROWS = `$user = User::where('email', 'ada@example.com')->first();

if (! $user->hasVerifiedEmail()) {
    throw new RuntimeException('Email not verified yet.');
}

$user->orders()->latest()->first();`;

/** The mock's canned N+1 run: four queries, three of them one posts query per user. */
const N_PLUS_ONE = 'User::all()->each(fn ($u) => $u->posts->count());';

/** The mock's canned delete: one row in users, listed in a Dry run's Writes tab. */
const DELETE = "User::where('email', 'linus@example.test')->delete();";

/** The newer of the two runs the mock seeds in the users scratchpad's history; it returns 2, the older one 3. */
const SEEDED_RUN = 'code-run-seed-users-2';

/** The scratchpad's header and the top of the editor and output, under the tab strip. */
const HEADER = { x: 471, y: 86, width: 801 };

/** Where the split between the editor and the output goes in the scenes that need a wider output. */
const WIDE_SPLIT = 700;

/** The output pane right of the editor, at the default split and at WIDE_SPLIT. */
const OUTPUT = { x: 910, y: 202, width: 345 };
const WIDE_OUTPUT = { x: WIDE_SPLIT + 4, y: 202, width: 1262 - WIDE_SPLIT - 4 };

/** On the `code` scenario: makes shop · Local the window's Project and switches to the code applet. */
async function openCode(page: Page): Promise<void> {
  await chooseShop(page);
  await page.getByTestId('projects.environment.name').filter({ hasText: 'Local' }).waitFor();
  await page.getByTestId('shell.switcher.code').click();
  await page.getByTestId('code.sidebar.section.project').waitFor();
}

async function openScratchpad(page: Page, id: string): Promise<void> {
  await page.getByTestId(`code.sidebar.item.${id}`).click();
  await page.getByTestId('code.toolbar').waitFor();
  await page.locator('[data-testid="code.editor"] .cm-content').waitFor();
}

/** Replaces the editor's text, as a paste would (typing would add closing brackets and indents). */
async function setCode(page: Page, code: string): Promise<void> {
  await page.locator('[data-testid="code.editor"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(code);
  await page.keyboard.press('Escape');
}

/** Drags the split between the editor and the output to WIDE_SPLIT. */
async function widenOutput(page: Page): Promise<void> {
  const box = await page.getByTestId('code.split.handle').boundingBox();
  if (!box) throw new Error('The split handle is not on screen.');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(WIDE_SPLIT, y, { steps: 8 });
  await page.mouse.up();
}

/**
 * Runs the shown scratchpad on a paused clock that starts at `at` (on 14 October 2026) and steps 20 ms at a time until
 * the run ends, so its duration and start time read the same on every run of the script. The clock then runs on. The
 * clock starts at 09:30, so times after 09:40 stay ahead of it even when the first load is slow.
 */
async function runAt(page: Page, at: string): Promise<void> {
  await page.clock.pauseAt(new Date(`2026-10-14T${at}Z`));
  await page.getByTestId('code.toolbar.run').click();
  const summary = page.getByTestId('code.status.summary');
  await summary.waitFor({ state: 'detached' });
  for (let step = 0; step < 500 && !(await summary.isVisible()); step++) await page.clock.runFor(20);
  await page.clock.resume();
  await summary.waitFor();
}

/** The users scratchpad with the showcase code, run, its posts opened. */
async function showcase(page: Page): Promise<void> {
  await openCode(page);
  await openScratchpad(page, USERS_SCRATCHPAD);
  await setCode(page, SHOWCASE);
  await runAt(page, '09:41:00');
  await page.getByTestId('code.value.root.posts.toggle').click();
  await rest(page);
}

/**
 * Three runs of the users scratchpad, a minute or two apart (two that return a user and one that throws), and the
 * History panel open: those three, then the two runs the mock seeds earlier that morning.
 */
async function history(page: Page): Promise<void> {
  await openCode(page);
  await openScratchpad(page, USERS_SCRATCHPAD);
  await setCode(page, SHOWCASE);
  await runAt(page, '09:41:00');
  await setCode(page, THROWS);
  await runAt(page, '09:42:30');
  await setCode(page, SHOWCASE);
  await runAt(page, '09:44:10');
  await widenOutput(page);
  await page.getByTestId('code.output.history').click();
  await historyRuns(page).nth(4).waitFor();
}

/** The History panel's runs, newest first. */
function historyRuns(page: Page) {
  return page.locator('[data-testid="code.history.panel"] li[data-testid^="code.history.run."]');
}

/** Runs the shown scratchpad in one of shop's environments: Change, its card, then Choose. */
async function chooseTarget(page: Page, environment: 'local' | 'production'): Promise<void> {
  await page.getByTestId('code.target.trigger').click();
  await page.getByTestId(`code.target.environment.${environment}`).click();
  await page.getByTestId('code.target.apply').click();
  await page.getByTestId('code.target.dialog').waitFor({ state: 'detached' });
}

/** The canned N+1 run in users, on its Queries tab with the output widened. */
async function nPlusOne(page: Page): Promise<void> {
  await openCode(page);
  await openScratchpad(page, USERS_SCRATCHPAD);
  await setCode(page, N_PLUS_ONE);
  await runAt(page, '09:41:00');
  await widenOutput(page);
  await page.getByTestId('code.output.tab.queries').click();
  await page.getByTestId('code.queries.group.0').waitFor();
}

export const SCENES: Scene[] = [
  {
    name: 'code-start',
    scenario: 'code',
    liveClock: true,
    async run(page) {
      await openCode(page);
      await page.getByTestId('code.welcome').waitFor();
    },
  },
  {
    name: 'code-scratchpad-menu',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    clip: { x: 204, y: 40, width: 520, height: 300 },
    async run(page) {
      await openCode(page);
      await page.getByTestId(`code.sidebar.item.${USERS_SCRATCHPAD}`).hover();
      await page.getByTestId(`code.sidebar.item.${USERS_SCRATCHPAD}.menu`).click();
      await page.getByTestId(`code.sidebar.item.${USERS_SCRATCHPAD}.delete`).waitFor();
    },
  },
  {
    name: 'code-shared',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    async run(page) {
      await openCode(page);
      await page.getByTestId('code.sidebar.shared.top-customers.php').click();
      await page.getByTestId('code.scratchpad.readOnly').waitFor();
      // ->take(10) becomes ->take(25).
      await page.locator('[data-testid="code.editor"] .cm-line').nth(2).click();
      await page.keyboard.press('End');
      for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
      await page.keyboard.insertText('25)');
      await page.getByTestId('code.toolbar.save').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-completion',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    clip: { x: 471, y: 86, width: 440, height: 330 },
    async run(page) {
      await openCode(page);
      await openScratchpad(page, USERS_SCRATCHPAD);
      await page.locator('[data-testid="code.editor"] .cm-content').click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Ord');
      await page.locator('.cm-tooltip-autocomplete').waitFor();
    },
  },
  {
    // The home page's picture of the applet ("A run, on the Result tab").
    name: 'code-run',
    scenario: 'code',
    liveClock: true,
    run: showcase,
  },
  {
    name: 'code-result-table',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    clip: { ...WIDE_OUTPUT, height: 340 },
    async run(page) {
      await showcase(page);
      await widenOutput(page);
      await page.getByTestId('code.value.root.posts.table').click();
      await rest(page);
    },
  },
  {
    name: 'code-dumps',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    clip: { ...OUTPUT, height: 150 },
    async run(page) {
      await showcase(page);
      await page.getByTestId('code.output.tab.dumps').click();
      await page.getByTestId('code.dumps.0').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-output',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    clip: { ...OUTPUT, height: 110 },
    async run(page) {
      await showcase(page);
      await page.getByTestId('code.output.tab.output').click();
      await page.getByTestId('code.output.text').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-queries',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    clip: { ...WIDE_OUTPUT, height: 250 },
    async run(page) {
      await showcase(page);
      await widenOutput(page);
      await page.getByTestId('code.output.tab.queries').click();
      await page.getByTestId('code.queries.2.menu').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-exception',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    async run(page) {
      await openCode(page);
      await openScratchpad(page, USERS_SCRATCHPAD);
      await setCode(page, THROWS);
      await runAt(page, '09:41:00');
      await page.getByTestId('code.exception').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-history-panel',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    clip: { ...HEADER, height: 420 },
    async run(page) {
      await history(page);
      await historyRuns(page).first().locator('[data-testid$=".menu"]').click();
      await page.getByRole('menuitem').last().waitFor();
    },
  },
  {
    name: 'code-history',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    clip: { ...HEADER, height: 420 },
    async run(page) {
      await history(page);
      // The panel lists the newest run first: the third is the one from 09:41:00.
      await historyRuns(page).nth(2).locator('[data-testid$=".view"]').click();
      await page.getByTestId('code.history.viewing').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-diff',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    // Clear of the split's handle, which sits beside the output halfway down.
    clip: { x: WIDE_SPLIT + 12, y: 202, width: 1262 - WIDE_SPLIT - 12, height: 340 },
    async run(page) {
      await openCode(page);
      await openScratchpad(page, USERS_SCRATCHPAD);
      await widenOutput(page);
      await page.getByTestId('code.output.history').click();
      await page.getByTestId(`code.history.run.${SEEDED_RUN}.menu`).click();
      await page.getByTestId(`code.history.run.${SEEDED_RUN}.compare`).click();
      // The comparison stays when the panel closes, and takes its width.
      await page.getByTestId('code.history.close').click();
      await page.getByTestId('code.diff.result.root').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-lens',
    scenario: 'code',
    liveClock: true,
    clip: { ...HEADER, height: 420 },
    async run(page) {
      await nPlusOne(page);
      await page.getByTestId('code.queries.group.0.toggle').click();
      await page.getByTestId('code.queries.1.badge.n1').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-levels',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    clip: { ...HEADER, height: 560 },
    async run(page) {
      await openCode(page);
      await openScratchpad(page, USERS_SCRATCHPAD);
      await chooseTarget(page, 'production');
      await page.getByTestId('code.level.help').click();
      await page.getByTestId('code.level.helpPanel').waitFor();
    },
  },
  {
    name: 'code-writes',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    // Without the status line: the run's duration differs from one take to the next.
    clip: { ...HEADER, height: 300 },
    async run(page) {
      await openCode(page);
      await openScratchpad(page, USERS_SCRATCHPAD);
      await chooseTarget(page, 'production');
      await setCode(page, DELETE);
      await page.getByTestId('code.level.dryRun').click();
      await page.getByTestId('code.toolbar.run').click();
      await page.getByTestId('projects.confirm.run').click();
      await page.getByTestId('code.status.rolledBack').waitFor();
      await page.getByTestId('code.output.tab.writes').click();
      await page.getByTestId('code.apply').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-picker',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    clip: { x: 400, y: 280, width: 480, height: 240 },
    async run(page) {
      // Without a link on Local, Explain asks which connection to use.
      await openCode(page);
      await runCommand(page, 'Show Project overview');
      await page.getByTestId(`projects.overview.link.database.connection.${LOCAL_SQLITE}.more`).click();
      await page.getByTestId(`projects.overview.unlink.${LOCAL_SQLITE}`).click();
      await page.getByTestId('projects.overview').press('Escape');
      await nPlusOne(page);
      await page.getByTestId('code.queries.group.0.menu').click();
      await page.getByTestId('code.queries.group.0.explain').click();
      await page.getByTestId('code.picker').waitFor();
    },
  },
  {
    name: 'code-target-place',
    scenario: 'code',
    liveClock: true,
    frame: { testIds: ['code.target.dialog'], pad: 24 },
    async run(page) {
      await openCode(page);
      await openScratchpad(page, USERS_SCRATCHPAD);
      await page.getByTestId('code.target.trigger').click();
      // Production asks first: a badge of its own since the v2 dialog (UI-30).
      await page.getByTestId('code.target.environment.production.asksFirst').waitFor();
    },
  },
  {
    name: 'code-target-dialog',
    lightOnly: true,
    scenario: 'code',
    liveClock: true,
    frame: { testIds: ['code.targetDialog'], pad: 24 },
    async run(page) {
      await openCode(page);
      await openScratchpad(page, USERS_SCRATCHPAD);
      await page.getByTestId('code.target.trigger').click();
      await page.getByTestId('code.target.configure').click();
      await page.getByTestId('code.targetDialog.service').waitFor();
    },
  },
];
