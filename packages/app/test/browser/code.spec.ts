import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { chooseProject, leaveHome, type MockApp, openApp, runFromPalette, test } from './_harness';

// Run-code C4 task 7 (run-code design §6, §7 "Mock core"): the code applet on the mock's `code` scenario. The showcase
// run renders the model tree, three queries and a dump; the toolbar stays on one line at 640 px; Run and Cancel work
// from the keyboard; axe passes. Screenshots in Graphite and Graphite Light go to test-results/ for the pull request.
// Code C8a task 6 (query-lens design §9): the lens on the canned N+1 run, the level defaults, a Dry run's Writes tab
// and Apply through the safety ladder's dialog, the dry-run-first message, lint diagnostics, and axe on the new views.
// Code C8b task 7 (query-lens design §4, §6, §9): Explain, Open and Open failing SQL into the database applet's tab with
// its banner and Show plan, the connection picker, the History panel with the seeded runs and their diff, Copy and
// Save as Markdown, and axe on each new view.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const USERS = '0191f0a0-0000-7000-8000-00000000d001';
const ORDERS = '0191f0a0-0000-7000-8000-00000000d002';
const SCRATCH = '0191f0a0-0000-7000-8000-00000000d003';
const LOCAL_SQLITE = '0191f0a0-0000-7000-8000-000000000004';
const NEWER_RUN = 'code-run-seed-users-2';
const OLDER_RUN = 'code-run-seed-users-1';

/** Opens the app on the code scenario with shop · Local active, and shows the code applet. */
async function openCode(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'code', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await expect(page.getByTestId('projects.environment.trigger')).toHaveAccessibleName(
    'Environment: Local (Local)',
  );
  await page.getByTestId('shell.switcher.code').click();
  await expect(page.getByTestId('code.sidebar.section.project')).toBeVisible();
}

async function openScratchpad(page: Page, id: string): Promise<void> {
  await page.getByTestId(`code.sidebar.item.${id}`).click();
  await expect(page.getByTestId('code.toolbar')).toBeVisible();
  await expect(page.getByTestId('code.editor')).toBeVisible();
}

/** Replaces the editor's text (typed as one insertion, so brackets aren't closed twice). */
async function setCode(page: Page, code: string): Promise<void> {
  await page.locator('[data-testid="code.editor"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(code);
  await expect(page.locator('[data-testid="code.editor"] .cm-content')).toHaveText(code);
}

/** Change, the environment's card in the place dialog, then Choose. */
async function chooseEnvironment(page: Page, key: string): Promise<void> {
  await page.getByTestId('code.target.trigger').click();
  await page.getByTestId(`code.target.environment.${key}`).click();
  await page.getByTestId('code.target.apply').click();
  await expect(page.getByTestId('code.target')).toContainText(key === 'production' ? 'Production' : 'Local');
}

/** Picks a level in the header's "Changes to data" control. */
async function chooseLevel(page: Page, level: 'readOnly' | 'dryRun' | 'write'): Promise<void> {
  await page.getByTestId(`code.level.${level}`).click();
}

const N_PLUS_ONE = 'User::all()->each(fn ($u) => $u->posts->count());';
const DELETE = "User::where('email', 'linus@example.test')->delete();";

/** Runs the canned N+1 run in users on shop · Local and shows its Queries tab. */
async function runNPlusOne(page: Page): Promise<void> {
  await openScratchpad(page, USERS);
  await setCode(page, N_PLUS_ONE);
  await page.getByTestId('code.toolbar.run').click();
  await expect(page.getByTestId('code.status.outcome')).toBeVisible();
  await page.getByTestId('code.output.tab.queries').click();
}

/** A Dry run of a delete in users on shop · Production, approved in the ladder's dialog; shows its Writes tab. */
async function dryRunDelete(page: Page): Promise<void> {
  await openScratchpad(page, USERS);
  await chooseEnvironment(page, 'production');
  await setCode(page, DELETE);
  await chooseLevel(page, 'dryRun');
  await page.getByTestId('code.toolbar.run').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('code.status.rolledBack')).toBeVisible();
  await page.getByTestId('code.output.tab.writes').click();
}

const serious = async (page: Page, include?: string): Promise<string[]> => {
  const builder = new AxeBuilder({ page });
  const results = await (include ? builder.include(include) : builder).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

async function runShowcase(page: Page): Promise<void> {
  await openScratchpad(page, USERS);
  await page.getByTestId('code.toolbar.run').click();
  await expect(page.getByTestId('code.status.outcome')).toBeVisible();
}

test('the showcase run renders the model tree, three queries and a dump', async ({ page }) => {
  await openCode(page);
  await runShowcase(page);
  await expect(page.getByTestId('code.value.root.summary')).toHaveText('App\\Models\\User #42');
  await page.getByTestId('code.value.root.posts.toggle').click();
  await expect(page.getByTestId('code.value.root.posts.summary')).toHaveText('Collection (3)');
  await expect(page.getByTestId('code.output.tab.queries')).toContainText('3');
  await page.getByTestId('code.output.tab.queries').click();
  await expect(page.locator('[data-testid^="code.queries."][data-testid$=".sql"]')).toHaveCount(3);
  await page.getByTestId('code.output.tab.dumps').click();
  await expect(page.getByTestId('code.dumps.0')).toBeVisible();
  await expect(page.getByTestId('code.status.summary')).toHaveAttribute('title', /8\.3\.12/);
});

test('at 640 px the header keeps its actions on one line, beside the title', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 640, height: 600 });
  await openCode(page);
  await openScratchpad(page, USERS);
  // With a lint finding, the widest the actions get.
  await setCode(page, 'User::truncate();');
  await expect(page.getByTestId('code.toolbar.lint')).toBeVisible();
  // One line: every control sits inside the actions' single row, side by side, none over another.
  const toolbar = await page.getByTestId('code.toolbar').boundingBox();
  const controls = ['code.toolbar.lint', 'code.toolbar.run'];
  let right = (toolbar?.x ?? 0) - 1;
  for (const id of controls) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box, id).not.toBeNull();
    const top = box?.y ?? 0;
    expect(top, id).toBeGreaterThanOrEqual(toolbar?.y ?? 0);
    expect(top + (box?.height ?? 0), id).toBeLessThanOrEqual((toolbar?.y ?? 0) + (toolbar?.height ?? 0));
    expect(box?.x ?? 0, `${id} starts after the control before it`).toBeGreaterThanOrEqual(right);
    right = (box?.x ?? 0) + (box?.width ?? 0);
  }
  expect(right, 'the last control ends inside the actions').toBeLessThanOrEqual(
    (toolbar?.x ?? 0) + (toolbar?.width ?? 0) + 1,
  );
  expect(toolbar?.height ?? 0).toBeLessThan(48);
  // Where it runs is the "Runs in" pill under them, which opens the place dialog.
  await expect(page.getByTestId('code.target')).toContainText('laravel.test');
  await expect(page.getByTestId('code.target.trigger')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('code-640.png') });
});

// UI bug hunt, finding 1: the resizable panels clip each pane's outer card ring, which left only its corner arcs. The
// polish pass (2026-12-24): the card's edge is a border inside it instead, so the pane still reads as a card.
test('the editor and output panes draw their edge as a border, not a ring their panels would clip', async ({
  page,
}) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  for (const pane of ['code.scratchpad.editor', 'code.output.panel']) {
    const { shadow, border } = await page.getByTestId(pane).evaluate((el) => {
      const style = getComputedStyle(el);
      return { shadow: style.boxShadow, border: style.borderTopWidth };
    });
    // Tailwind writes shadow-none as transparent layers.
    expect(shadow.match(/rgba?\([^)]*\)/g)?.filter((colour) => !/,\s*0\)$/.test(colour)) ?? [], pane).toEqual(
      [],
    );
    expect(border, pane).toBe('1px');
  }
});

test('runs and cancels from the keyboard alone', async ({ page }) => {
  await openCode(page);
  // scratch is in no Project, so it shows under No project (UI-19).
  await chooseProject(page, null);
  await openScratchpad(page, SCRATCH);
  await page.locator('[data-testid="code.editor"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('sleep(60);');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('code.toolbar.cancel')).toBeEnabled();
  await expect(page.locator('[data-testid="code.editor"] .cm-content')).toHaveText('sleep(60);');
  await page.keyboard.press('ControlOrMeta+.');
  await expect(page.getByTestId('code.status.outcome')).toHaveAttribute('data-outcome', 'cancelled');
});

// UI bug hunt, finding 7: the recent scratchpads sit under the welcome's text, not at the pane's foot.
test('the welcome keeps Recent under New scratchpad', async ({ page }) => {
  await openCode(page);
  await expect(page.getByTestId('code.welcome.recent')).toBeVisible();
  const action = await page.getByTestId('shared.emptyState.action').boundingBox();
  const recent = await page.getByTestId('code.welcome.recent').boundingBox();
  expect((recent?.y ?? 0) - (action?.y ?? 0) - (action?.height ?? 0)).toBeLessThan(80);
});

// UI bug hunt, finding 4: a run's time ("07:22 AM") stays on one line in Past runs.
test("Past runs keeps each run's time on one line", async ({ page }) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  await page.getByTestId('code.toolbar.run').click();
  await expect(page.getByTestId('code.status.summary')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('code.sidebar.runLog').click();
  const times = page.locator('[data-testid^="code.pastRuns.run."][data-testid$=".time"]');
  await expect(times.first()).toBeVisible();
  const lines = await times.evaluateAll((spans) => spans.map((span) => span.getClientRects().length));
  expect(lines.every((count) => count === 1)).toBe(true);
});

// UI bug hunt 2, finding 7: at the smallest window a run's result and the History tab stay in reach.
test("at 800 × 500 a run's result keeps room under the status and tabs, and History stays in reach", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await openCode(page);
  await openScratchpad(page, USERS);
  await page.getByTestId('code.toolbar.run').click();
  await expect(page.getByTestId('code.status.summary')).toBeVisible({ timeout: 20_000 });
  const body = page.getByTestId('code.output.panel').locator('[role="tabpanel"]');
  // Its minimum (6rem on the UI's spacing scale), not squeezed to a sliver.
  const least = await body.evaluate((el) => parseFloat(getComputedStyle(el).minHeight));
  expect(least).toBeGreaterThanOrEqual(80);
  expect((await body.boundingBox())?.height).toBeGreaterThanOrEqual(least - 1);
  const value = page.locator('[data-testid^="code.value.root"]').first();
  await value.scrollIntoViewIfNeeded();
  await expect(value).toBeInViewport();
  const history = page.getByTestId('code.output.history');
  await history.scrollIntoViewIfNeeded();
  await expect(history).toBeInViewport();
});

// Keyboard hunt, item 7: a new scratchpad is for typing in, wherever it was made from.
test('a new scratchpad takes the focus in its editor, from the empty state, the sidebar and the palette', async ({
  page,
}) => {
  await openCode(page);
  const editor = page.locator('[data-testid="code.editor"] .cm-content');
  await page.getByTestId('shared.emptyState.action').focus();
  await page.keyboard.press('Enter');
  await expect(editor).toBeFocused();
  await page.keyboard.type('$a = 1;');
  await expect(editor).toContainText('$a = 1;');
  await page.getByTestId('code.sidebar.new').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: /Scratchpad 2/ })).toHaveAttribute('aria-selected', 'true');
  await expect(editor).toBeFocused();
  await runFromPalette(page, 'New scratchpad');
  await expect(page.getByRole('tab', { name: /Scratchpad 3/ })).toHaveAttribute('aria-selected', 'true');
  await expect(editor).toBeFocused();
});

// Keyboard hunt, item 8: ⌘W leaves the focus on what takes the closed tab's place.
test('⌘W moves the focus to the tab shown next, then to New scratchpad once none is left', async ({
  page,
}) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  await openScratchpad(page, ORDERS);
  await page.locator('[data-testid="code.editor"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+W');
  const users = page.getByRole('tab', { name: /^users/ });
  await expect(users).toHaveAttribute('aria-selected', 'true');
  await expect(users).toBeFocused();
  await page.keyboard.press('ControlOrMeta+W');
  await expect(page.getByTestId('shared.emptyState.action')).toBeFocused();
});

test('the code applet passes axe with a run on screen', async ({ page }) => {
  await openCode(page);
  await runShowcase(page);
  expect(await serious(page)).toEqual([]);
});

test('the lens sums up the N+1 run, folds its group and marks line 1', async ({ page }) => {
  await openCode(page);
  await runNPlusOne(page);
  await expect(page.getByTestId('code.queries.summary')).toHaveText(
    '4 queries · 2 duplicates (N+1 on posts) · 2 ms',
  );
  await expect(page.getByTestId('code.queries.group.0.label')).toHaveText('posts · ×3 · 1.5 ms');
  await expect(page.getByTestId('code.queries.1')).toHaveCount(0);
  await page.getByTestId('code.queries.group.0.toggle').click();
  await expect(page.getByTestId('code.queries.1.badge.n1')).toBeVisible();
  const marker = page.getByTestId('code.editor.lens.1');
  await expect(marker).toHaveText('▲4');
  await expect(marker).toHaveAttribute('data-warn', 'true');
  await expect(page.getByTestId('code.status.lens')).toHaveText('4 queries');
  expect(await serious(page)).toEqual([]);
});

test('production starts Read-only and local at Write', async ({ page }) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  await expect(page.getByTestId('code.level.group')).toHaveAttribute('data-value', 'write');
  await chooseEnvironment(page, 'production');
  await expect(page.getByTestId('code.level.group')).toHaveAttribute('data-value', 'readOnly');
  await page.getByTestId('code.level.help').click();
  await expect(page.getByTestId('code.level.helpPanel')).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await chooseEnvironment(page, 'local');
  await expect(page.getByTestId('code.level.group')).toHaveAttribute('data-value', 'write');
});

test("a Dry run lists its writes, and Apply goes through the ladder's dialog", async ({ page }) => {
  await openCode(page);
  await dryRunDelete(page);
  await expect(page.getByTestId('code.writes.0.text')).toHaveText('would delete 1 row in users');
  await expect(page.getByTestId('code.apply.warning')).toContainText('happen again');
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('code.apply').click();
  await expect(page.getByTestId('projects.confirm')).toBeVisible();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('code.status.applied')).toHaveText('Applied');
  await page.getByTestId('code.output.tab.writes').click();
  await expect(page.getByTestId('code.writes.0.text')).toHaveText('deleted 1 row in users');
});

test('a Write on production says it needs a dry run first, and starts nothing', async ({ page }) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  await chooseEnvironment(page, 'production');
  await setCode(page, DELETE);
  await chooseLevel(page, 'write');
  await page.getByTestId('code.toolbar.run').click();
  await expect(page.getByTestId('code.refusal')).toContainText('This environment needs a dry run first.');
  await expect(page.getByTestId('projects.confirm')).toHaveCount(0);
  await expect(page.getByTestId('code.status.outcome')).toHaveCount(0);
  await page.getByTestId('code.refusal.dryRun').click();
  await expect(page.getByTestId('code.level.group')).toHaveAttribute('data-value', 'dryRun');
  await expect(page.getByTestId('projects.confirm')).toBeVisible();
});

test('the lint marks User::truncate() and counts it in the toolbar', async ({ page }) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  await setCode(page, 'User::truncate();');
  await expect(page.locator('[data-testid="code.editor"] .cm-lintRange-error')).toHaveCount(1);
  await expect(page.getByTestId('code.toolbar.lint')).toHaveText('1');
  await page.getByTestId('code.toolbar.lint').click();
  await expect(page.getByTestId('code.toolbar.lint.0')).toContainText('Truncates a table');
});

/** The database applet's query editor text. */
const queryEditor = (page: Page) => page.locator('[data-testid="query.editor"] .cm-content');

/** Opens the N+1 group's ⋯ menu and picks an action for its first member. */
async function groupAction(page: Page, action: 'explain' | 'open'): Promise<void> {
  await page.getByTestId('code.queries.group.0.menu').click();
  await page.getByTestId(`code.queries.group.0.${action}`).click();
}

test('Explain opens the posts query with = 1 on the linked connection; Show plan shows its plan', async ({
  page,
}) => {
  await openCode(page);
  await runNPlusOne(page);
  await groupAction(page, 'explain');
  await expect(page.getByTestId('query.handoff.banner')).toContainText('Nothing has run yet');
  await expect(queryEditor(page)).toContainText('"user_id" = 1 ');
  await expect(
    page.locator('[data-testid^="query.results.tab."]:not([data-testid$=".messages"])'),
  ).toHaveCount(0);
  expect(await serious(page, '[data-testid="query.handoff.banner"]')).toEqual([]);
  await page.getByTestId('query.handoff.showPlan').click();
  await expect(page.getByTestId('query.handoff.banner')).toHaveCount(0);
  // WP 5.9: the visual plan, without ANALYZE.
  await expect(page.getByTestId('query.results.tab.plan')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-testid^="query.plan.row."]').first()).toBeVisible();
  await expect(page.getByTestId('query.plan.summary')).toContainText('Estimated, without running it');
});

test('Open gives a plain query tab with the values filled in', async ({ page }) => {
  await openCode(page);
  await runNPlusOne(page);
  await page.getByTestId('code.queries.0.menu').click();
  await page.getByTestId('code.queries.0.open').click();
  await expect(queryEditor(page)).toContainText('select * from "users"');
  await expect(page.getByTestId('query.handoff.banner')).toHaveCount(0);
});

test('without a link, Explain asks for the connection and links it', async ({ page }) => {
  await openCode(page);
  await runFromPalette(page, 'Show Project overview');
  await page.getByTestId(`projects.overview.link.database.connection.${LOCAL_SQLITE}.more`).click();
  await page.getByTestId(`projects.overview.unlink.${LOCAL_SQLITE}`).click();
  await page.getByTestId('projects.overview').press('Escape');
  await runNPlusOne(page);
  await groupAction(page, 'explain');
  await expect(page.getByTestId('code.picker.reason')).toContainText(
    'Local has no database connection linked',
  );
  await expect(page.getByTestId('code.picker.link')).toHaveAttribute('data-state', 'checked');
  expect(await serious(page, '[data-testid="code.picker"]')).toEqual([]);
  await page.getByTestId('code.picker.continue').click();
  await expect(queryEditor(page)).toContainText('"user_id" = 1 ');
  // Linked now: the next Explain needs no picker.
  await page.getByTestId('shell.switcher.code').click();
  await page.getByTestId('code.output.tab.queries').click();
  await groupAction(page, 'explain');
  await expect(page.getByTestId('code.picker')).toHaveCount(0);
  await expect(page.getByTestId('query.handoff.banner')).toBeVisible();
});

test('Open failing SQL opens the missing_table statement with 5 filled in, marked', async ({ page }) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  await setCode(page, "DB::select('select * from missing_table where id = ?', [5]);");
  await page.getByTestId('code.toolbar.run').click();
  await page.getByTestId('code.exception.openFailingSql').click();
  await expect(queryEditor(page)).toHaveText('select * from missing_table where id = 5');
  await expect(page.getByTestId('query.handoff.banner')).toContainText('failed at the marked place');
});

test('the History panel lists the seeded runs, compares them, and exports Markdown', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openCode(page);
  await openScratchpad(page, USERS);
  await page.getByTestId('code.output.history').click();
  const rows = page.locator('[data-testid="code.history.panel"] li[data-testid^="code.history.run."]');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAttribute('data-testid', `code.history.run.${NEWER_RUN}`);
  expect(await serious(page, '[data-testid="code.history.panel"]')).toEqual([]);

  await page.getByTestId(`code.history.run.${NEWER_RUN}.menu`).click();
  await page.getByTestId(`code.history.run.${NEWER_RUN}.compare`).click();
  await expect(page.getByTestId('code.diff.result.root')).toHaveAttribute('data-kind', 'changed');
  await expect(page.getByTestId('code.diff.result.root')).toContainText(/3\s*→.*2/);
  await expect(page.getByTestId('code.diff.before')).toHaveValue(OLDER_RUN);
  // The run pickers show their whole text (ROB-119). A select reports no overflow when it cuts its text, so compare
  // its content box with the height of its font's glyphs.
  for (const side of ['before', 'after'])
    expect(
      await page.getByTestId(`code.diff.${side}`).evaluate((select) => {
        const style = getComputedStyle(select);
        const context = document.createElement('canvas').getContext('2d')!;
        context.font = style.font;
        const metrics = context.measureText(select.textContent ?? '');
        const glyphs = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
        const content = select.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
        return content >= glyphs;
      }),
    ).toBe(true);
  expect(await serious(page, '[data-testid="code.diff"]')).toEqual([]);
  await page.getByTestId('code.diff.close').click();

  await page.getByTestId(`code.history.run.${OLDER_RUN}.menu`).click();
  await page.getByTestId(`code.history.run.${OLDER_RUN}.copyMarkdown`).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('```php');

  await page.getByTestId(`code.history.run.${OLDER_RUN}.menu`).click();
  await page.getByTestId(`code.history.run.${OLDER_RUN}.saveMarkdown`).click();
  await page.getByTestId('shell.dialog.input').fill('/Users/dev/Notes/users.md');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Saved the run as Markdown')).toBeVisible();
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openCode(page, { 'appearance.theme': kind, [pick]: theme });
    await expect(page.getByTestId('code.welcome')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-welcome-${theme}.png`) });
    await runShowcase(page);
    await page.getByTestId('code.value.root.posts.toggle').click();
    await page.screenshot({ path: testInfo.outputPath(`code-result-${theme}.png`) });
    await page.getByTestId('code.output.tab.queries').click();
    await page.screenshot({ path: testInfo.outputPath(`code-queries-${theme}.png`) });
    await page.getByTestId('code.target.trigger').click();
    await expect(page.getByTestId('code.target.environment.production')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-target-${theme}.png`) });
    await page.keyboard.press('Escape');
    // Query-lens design §8: the N+1 group, the level control with its help, and a Dry run's Writes tab.
    await setCode(page, N_PLUS_ONE);
    await page.getByTestId('code.toolbar.run').click();
    await expect(page.getByTestId('code.status.lens')).toBeVisible();
    await page.getByTestId('code.output.tab.queries').click();
    await page.getByTestId('code.queries.group.0.toggle').click();
    await page.screenshot({ path: testInfo.outputPath(`code-lens-${theme}.png`) });
    await chooseEnvironment(page, 'production');
    await page.getByTestId('code.level.help').click();
    await expect(page.getByTestId('code.level.helpPanel')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-levels-${theme}.png`) });
    await page.keyboard.press('Escape');
    await setCode(page, DELETE);
    await chooseLevel(page, 'dryRun');
    await page.getByTestId('code.toolbar.run').click();
    await page.getByTestId('projects.confirm.run').click();
    await expect(page.getByTestId('code.status.rolledBack')).toBeVisible();
    await page.getByTestId('code.output.tab.writes').click();
    await expect(page.getByTestId('code.apply')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-writes-${theme}.png`) });
    // Code C8b: the History panel, a diff, the connection picker and the database tab's banner.
    await chooseEnvironment(page, 'local');
    await page.getByTestId('code.output.history').click();
    await expect(page.getByTestId(`code.history.run.${NEWER_RUN}`)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-history-${theme}.png`) });
    await page.getByTestId(`code.history.run.${NEWER_RUN}.menu`).click();
    await page.getByTestId(`code.history.run.${NEWER_RUN}.compare`).click();
    await expect(page.getByTestId('code.diff.result.root')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-diff-${theme}.png`) });
    await page.getByTestId('code.diff.close').click();
    await page.getByTestId('code.history.close').click();
    // scratch is in no Project, so it shows under No project (UI-19).
    await chooseProject(page, null);
    await openScratchpad(page, SCRATCH);
    await setCode(page, N_PLUS_ONE);
    await page.getByTestId('code.toolbar.run').click();
    await expect(page.getByTestId('code.status.lens')).toBeVisible();
    await page.getByTestId('code.output.tab.queries').click();
    await groupAction(page, 'explain');
    await expect(page.getByTestId('code.picker')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-picker-${theme}.png`) });
    await page.getByTestId('code.picker.continue').click();
    await expect(page.getByTestId('query.handoff.banner')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-handoff-banner-${theme}.png`) });
  });
}

// The hunt of 2026-11-18, findings 6 and 7: a long name truncates in the list and in the header, so the list never
// scrolls sideways and Run and the ··· stay in the window at 1280 and 800 wide.
test('a long scratchpad name truncates, and the list and the header keep their width', async ({ page }) => {
  const long = 'Backfill missing invoice numbers for legacy EU customers before the 2026 audit';
  await openCode(page);
  await page.getByTestId(`code.sidebar.item.${USERS}`).hover();
  await page.getByTestId(`code.sidebar.item.${USERS}.menu`).click();
  await page.getByTestId(`code.sidebar.item.${USERS}.rename`).click();
  await page.getByTestId('shell.dialog.input').fill(long);
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByTestId(`code.sidebar.item.${USERS}.name`)).toHaveText(long);
  await openScratchpad(page, USERS);
  await expect(page.getByTestId('code.header.name')).toHaveAttribute('title', long);
  for (const [width, height] of [
    [1280, 720],
    [800, 500],
  ] as const) {
    await page.setViewportSize({ width, height });
    const list = page.getByTestId('code.sidebar.list');
    expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth), `${width}`).toBe(true);
    for (const id of ['code.toolbar.run', 'code.header.more']) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box && box.x + box.width <= width, `${id} at ${width}`).toBe(true);
    }
  }
});

// Finding 8: the editor/result split keeps the size the user gave it with its tab, across a switch and a reload.
test('the editor/result split keeps its size with its tab, across a switch and a reload', async ({
  page,
}) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  await openScratchpad(page, ORDERS);
  const editor = page.getByTestId('code.scratchpad.editor');
  const height = async (): Promise<number> => (await editor.boundingBox())?.height ?? 0;
  const before = await height();
  const handle = await page.getByTestId('code.split.handle').boundingBox();
  if (!handle) throw new Error('no split handle');
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y - 120, { steps: 8 });
  await page.mouse.up();
  const moved = await height();
  expect(moved).toBeLessThan(before - 80);

  await page.getByRole('tab', { name: /^users/ }).click();
  await expect.poll(height).toBeCloseTo(before, -1);
  await page.getByRole('tab', { name: /^orders/ }).click();
  await expect.poll(height).toBeCloseTo(moved, -1);

  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  await page.getByTestId('shell.switcher.code').click();
  await expect(page.getByRole('tab', { name: /^orders/ })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(height).toBeCloseTo(moved, -1);
});
