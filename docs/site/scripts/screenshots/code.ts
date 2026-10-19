import type { Page } from 'playwright';

import { chooseShop, rest, USERS_SCRATCHPAD, type Scene } from './harness.ts';

// The code applet: scratchpads, runs and their output, targets and history (the code/ pages). Every scene starts on
// the mock's `code` scenario with shop · Local active, as packages/app/test/browser/code.spec.ts does.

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

/** Where the split between the editor and the output goes in the scenes that need a wider output. */
const WIDE_SPLIT = 560;

/** The output pane right of the editor, at the default split and at WIDE_SPLIT. */
const OUTPUT = { x: 843, y: 124, width: 427 };
const WIDE_OUTPUT = { x: WIDE_SPLIT + 2, y: 124, width: 1270 - WIDE_SPLIT - 2 };

/** On the `code` scenario: makes shop · Local the window's Project and switches to the code applet. */
async function openCode(page: Page): Promise<void> {
  await chooseShop(page);
  await page.getByTestId('projects.environment.trigger').filter({ hasText: 'Local' }).waitFor();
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

/** Three runs of the users scratchpad, a minute or two apart: two that return a user and one that throws. */
async function history(page: Page): Promise<void> {
  await openCode(page);
  await openScratchpad(page, USERS_SCRATCHPAD);
  await setCode(page, SHOWCASE);
  await runAt(page, '09:41:00');
  await setCode(page, THROWS);
  await runAt(page, '09:42:30');
  await setCode(page, SHOWCASE);
  await runAt(page, '09:44:10');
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
    scenario: 'code',
    liveClock: true,
    clip: { x: 0, y: 0, width: 480, height: 300 },
    async run(page) {
      await openCode(page);
      await page.getByTestId(`code.sidebar.item.${USERS_SCRATCHPAD}`).hover();
      await page.getByTestId(`code.sidebar.item.${USERS_SCRATCHPAD}.menu`).click();
      await page.getByTestId(`code.sidebar.item.${USERS_SCRATCHPAD}.delete`).waitFor();
    },
  },
  {
    name: 'code-shared',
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
    scenario: 'code',
    liveClock: true,
    clip: { x: 318, y: 44, width: 524, height: 220 },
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
    scenario: 'code',
    liveClock: true,
    clip: { ...WIDE_OUTPUT, height: 250 },
    async run(page) {
      await showcase(page);
      await widenOutput(page);
      await page.getByTestId('code.output.tab.queries').click();
      await page.getByTestId('code.queries.2.open').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-exception',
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
    name: 'code-history-menu',
    scenario: 'code',
    liveClock: true,
    clip: { x: 880, y: 44, width: 400, height: 240 },
    async run(page) {
      await history(page);
      await page.getByTestId('code.toolbar.history').click();
      await page.getByRole('menu').waitFor();
    },
  },
  {
    name: 'code-history',
    scenario: 'code',
    liveClock: true,
    clip: { x: 318, y: 44, width: 962, height: 340 },
    async run(page) {
      await history(page);
      await page.getByTestId('code.toolbar.history').click();
      // The menu lists the newest run first.
      await page.getByRole('menuitem').last().click();
      await page.getByTestId('code.history.viewing').waitFor();
      await rest(page);
    },
  },
  {
    name: 'code-target-menu',
    scenario: 'code',
    liveClock: true,
    clip: { x: 318, y: 44, width: 524, height: 320 },
    async run(page) {
      await openCode(page);
      await openScratchpad(page, USERS_SCRATCHPAD);
      await page.getByTestId('code.target.trigger').click();
      await page.getByTestId('code.target.environment.production').waitFor();
    },
  },
  {
    name: 'code-target-dialog',
    scenario: 'code',
    liveClock: true,
    clip: { x: 397, y: 193, width: 486, height: 414 },
    async run(page) {
      await openCode(page);
      await openScratchpad(page, USERS_SCRATCHPAD);
      await page.getByTestId('code.target.trigger').click();
      await page.getByTestId('code.target.configure').click();
      await page.getByTestId('code.targetDialog.service').waitFor();
    },
  },
];
