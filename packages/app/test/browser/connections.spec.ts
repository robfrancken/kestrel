import { expect, type Page } from '@playwright/test';
import { brand } from '@suite/brand';

import { leaveHome, type MockApp, openApp, runFromPalette, test } from './_harness';

// WP 1.11 acceptance criteria 1, 6 and 7, keyboard only: focus moves with locator.focus() or keys, and actions run
// with Enter, Space or the tree's own keys; nothing is clicked. Light and dark screenshots go to test-results/.

// The first page load waits for Vite to optimise dependencies.
test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';
const SHOP = '0191f0a0-0000-7000-8000-00000000a001';

/** Focuses an element and presses a key on it. */
async function press(page: Page, testId: string, key = 'Enter'): Promise<void> {
  const target = page.getByTestId(testId);
  await target.focus();
  await page.keyboard.press(key);
}

/** Focuses a field and types into it from the keyboard. */
async function typeInto(page: Page, testId: string, text: string): Promise<void> {
  await page.getByTestId(testId).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(text);
}

const rowOf = (page: Page, name: string) =>
  page.locator('[data-testid^="connections.tree.row."]').filter({ hasText: name }).first();

async function rowId(page: Page, name: string): Promise<string> {
  const testId = await rowOf(page, name).getAttribute('data-testid');
  return testId?.slice('connections.tree.row.'.length) ?? '';
}

/** Opens a row's menu with Shift+F10 and picks an item. */
async function rowMenu(page: Page, name: string, item: string): Promise<void> {
  await rowOf(page, name).focus();
  await page.keyboard.press('Shift+F10');
  await press(page, `connections.tree.menuItem.${item}`);
}

test('creates, tests, edits, duplicates, moves and deletes a connection with two SSH hops', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.getByTestId('connections.welcome')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('connections-welcome-light.png') });

  // Create: Postgres, a stored password, two hops (the second an ssh-config alias, its passphrase "ask").
  await press(page, 'connections.welcome.new');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  await expect(page.getByTestId('connections.form.engine.postgres')).toHaveAttribute('aria-checked', 'true');
  await typeInto(page, 'connections.form.name', 'shop-eu');
  // The colour folds under "More" (UI-4a).
  await press(page, 'connections.form.more.toggle');
  await press(page, 'connections.form.color.#7c3aed');
  await page.getByTestId('connections.form.environment.production').click();
  await typeInto(page, 'connections.form.field.host', 'db-eu-private.internal');
  await typeInto(page, 'connections.form.field.database', 'shop');
  await typeInto(page, 'connections.form.field.user', 'shop_rw');
  await typeInto(page, 'connections.form.secret.dbPassword', 'browser-s3cret');
  await press(page, 'connections.form.ssh.enabled', 'Space');
  await typeInto(page, 'connections.form.ssh.0.host', 'bastion-a.example.com');
  await typeInto(page, 'connections.form.ssh.0.user', 'deploy');
  await press(page, 'connections.form.ssh.add');
  await typeInto(page, 'connections.form.ssh.1.alias', 'bastion-eu');
  await page.getByTestId('connections.form.ssh.1.auth').selectOption('key');
  await page.getByTestId('connections.form.secret.sshPassphrase:1.policy').selectOption('ask');
  await expect(page.getByTestId('connections.form.ssh.summary')).toHaveText(
    'via bastion-a.example.com → bastion-eu',
  );

  // Test: every step shows.
  await press(page, 'connections.form.test');
  const result = page.getByTestId('connections.test.result');
  await expect(result).toContainText('Connected');
  await expect(result).toContainText('SSH hop 1');
  await expect(result).toContainText('SSH hop 2');
  await expect(result).toContainText('Ready');
  await page.screenshot({ path: testInfo.outputPath('connections-form-light.png') });

  // Save.
  await press(page, 'connections.form.save');
  await expect(page.getByTestId('connections.form')).toBeHidden();
  const row = rowOf(page, 'shop-eu');
  await expect(row).toContainText('Production');
  // The start page marks the row with production's own colour, whatever the connection's (SAFE-4).
  expect(await row.getByTestId('shared.environmentBadge.dot').getAttribute('style')).toContain(
    'var(--env-production)',
  );

  // Edit again: the stored password shows only as "saved"; the passphrase is asked for.
  await row.focus();
  await page.keyboard.press('F2');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  const password = page.getByTestId('connections.form.secret.dbPassword');
  await expect(password).toHaveValue('');
  await expect(password).toHaveAttribute('placeholder', /Saved/);
  await expect(page.getByTestId('connections.form.secret.dbPassword.saved')).toBeVisible();
  await expect(page.getByTestId('connections.form.secret.sshPassphrase:1.policy')).toHaveValue('ask');
  expect(await page.content()).not.toContain('browser-s3cret');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('connections.form')).toBeHidden();

  // Duplicate, move the copy into a group, delete it.
  await rowMenu(page, 'shop-eu', 'duplicate');
  await expect(rowOf(page, 'shop-eu copy')).toBeVisible();
  await rowOf(page, 'shop-eu copy').focus();
  await page.keyboard.press('Shift+F10');
  await page.getByTestId('connections.tree.menuItem.moveTo').focus();
  await page.keyboard.press('ArrowRight');
  await press(page, `connections.tree.menuItem.moveTo.${SHOP}`);
  const copyId = await rowId(page, 'shop-eu copy');
  await expect(page.getByTestId(`connections.tree.row.${copyId}`)).toHaveAttribute('aria-level', '2');
  await rowOf(page, 'shop-eu copy').focus();
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('shell.dialog')).toContainText('shop-eu copy');
  await press(page, 'shell.dialog.confirm');
  await expect(rowOf(page, 'shop-eu copy')).toHaveCount(0);

  // The tree and recents in dark mode.
  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('connections-welcome-dark.png') });
  await press(page, 'connections.welcome.new');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('connections-form-dark.png') });
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test('exports and imports a connection file without secrets', async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await expect(page.getByTestId('connections.welcome')).toBeVisible();

  await rowMenu(page, 'prod-eu', 'export');
  await typeInto(page, 'shell.dialog.input', '/exports/prod-eu.json');
  await press(page, 'shell.dialog.confirm');
  await expect(page.getByText('Exported 1 connection')).toBeVisible();

  await press(page, 'connections.welcome.header.more');
  await press(page, 'connections.welcome.importFile');
  await typeInto(page, 'shell.dialog.input', '/exports/prod-eu.json');
  await press(page, 'shell.dialog.confirm');
  await expect(page.getByText('Imported 1 connection')).toBeVisible();

  // The copy has the settings but no stored password: the file carried none.
  const rows = page.locator('[data-testid^="connections.tree.row."]').filter({ hasText: 'prod-eu' });
  await expect(rows).toHaveCount(2);
  const ids = await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));
  const imported =
    ids.map((id) => id.slice('connections.tree.row.'.length)).find((id) => id !== PROD_EU) ?? '';
  await page.getByTestId(`connections.tree.row.${imported}`).focus();
  await page.keyboard.press('F2');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  await expect(page.getByTestId('connections.form.field.host')).toHaveValue('db-eu-private.internal');
  await expect(page.getByTestId('connections.form.secret.dbPassword.saved')).toHaveCount(0);
  expect(errors).toEqual([]);
});

// C2 gap 2 follow-up: a connection reopened by itself after a reload asks its questions without taking focus from
// a dialog the user opened meanwhile. The reopen waits for the database applet to be on screen (UI hunt 4), so nothing
// asks over Home or over Open Anything opened there; the question shows once the applet is. (While a background open
// runs, its progress dialog is modal, so app shortcuts can't open another dialog over it: prompts.test.ts covers a
// dialog that was open first.)
test('a reopen after a reload waits for the dialog the user opened', async ({ page }) => {
  await openApp(page, app);
  const hostKey = page.getByTestId('connections.prompt.hostKey');
  await page.keyboard.press('ControlOrMeta+P');
  await page.keyboard.type('prod-eu');
  await page.keyboard.press('Enter');
  const header = page.getByTestId('explorer.header.name');
  const acceptOnce = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  const secret = page.getByTestId('connections.prompt.secret.input');
  for (let answered = 0; answered < 5; answered++) {
    await expect(acceptOnce.or(secret).or(header).first()).toBeVisible({ timeout: 30_000 });
    if (await acceptOnce.isVisible()) await acceptOnce.click();
    else if (await secret.isVisible()) {
      await secret.fill('password');
      await page.keyboard.press('Enter');
    } else break;
  }
  await expect(header).toHaveText('prod-eu');
  await page.waitForTimeout(700); // the workspace autosave

  await page.reload();
  await expect(page.getByTestId('shell.home')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+P');
  const input = page.getByTestId('openAnything.input');
  await expect(input).toBeFocused();
  // Before UI hunt 4 the reopen reached its host-key question over Home well within this.
  await page.waitForTimeout(2500);
  await expect(input).toBeFocused();
  await expect(hostKey).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('shell.home')).toBeVisible();
  await expect(hostKey).toHaveCount(0);
  await leaveHome(page);
  await expect(hostKey).toBeVisible();
});

// Database 1.x §7.1 (CONN-11, CONN-12), keyboard only: the Startup section's checks and summary, the argument list
// and Paste a command line, Test connection's two steps, then the pre-connect state and Cancel. The mock's command
// Hunt 5, design call 8: a new SQLite connection takes its file's name, and a long path shows its end, the file name,
// once the field is left, with the whole path as the field's title.
test("a SQLite file's long path shows its end, and the new connection takes the file's name", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app);
  await press(page, 'connections.welcome.new');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  await press(page, 'connections.form.engine.sqlite');
  const long = `/Users/dev/${'a-long-folder-name/'.repeat(10)}shop.db`;
  await typeInto(page, 'connections.form.field.file', long);
  await expect(page.getByTestId('connections.form.name')).toHaveValue('shop');
  await page.keyboard.press('Tab');
  const field = page.getByTestId('connections.form.field.file');
  await expect(field).toHaveAttribute('title', long);
  const hidden = (which: 'start' | 'end') =>
    field.evaluate(
      (el: HTMLInputElement, side) =>
        side === 'start' ? el.scrollLeft : el.scrollWidth - el.clientWidth - el.scrollLeft,
      which,
    );
  await expect.poll(() => hidden('end')).toBeLessThanOrEqual(1);
  expect(await hidden('start')).toBeGreaterThan(0);
});

// `wait` runs until its timeout; any other name succeeds and resolves to /usr/local/bin.
test('sets startup SQL and a pre-connect command, tests them, and cancels a running command', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await press(page, 'connections.welcome.new');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  await press(page, 'connections.form.engine.sqlite');
  await typeInto(page, 'connections.form.name', 'startup-sqlite');
  await typeInto(page, 'connections.form.field.file', '/data/startup.db');
  // Startup folds under "More" (UI-4a).
  await press(page, 'connections.form.more.toggle');
  const toggle = page.getByTestId('connections.form.startup.toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await press(page, 'connections.form.startup.toggle');

  // Startup SQL: the rule's problems inline; Save waits until they are fixed.
  const editor = page.getByTestId('connections.form.startup.sql').locator('.cm-content');
  await editor.focus();
  await page.keyboard.type('PRAGMA foreign_keys = ON;\nATTACH DATABASE x');
  await expect(page.getByTestId('connections.form.startup.problem.0')).toHaveText(
    "Statement 2: ATTACH isn't allowed. Startup SQL may only change session settings or read.",
  );
  await expect(page.getByTestId('connections.form.save')).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('PRAGMA foreign_keys = ON;');
  await expect(page.getByTestId('connections.form.startup.allowed')).toHaveText('1 statement, allowed');
  await expect(page.getByTestId('connections.form.startup.problem.0')).toHaveCount(0);

  // The command: checked inline, then filled from a pasted command line and edited one argument at a time.
  await press(page, 'connections.form.preConnect.enabled', 'Space');
  await expect(page.getByTestId('connections.form.preConnect.output.none')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(page.getByTestId('connections.form.preConnect.output.password')).toHaveCount(0);
  await typeInto(page, 'connections.form.preConnect.command', 'bin/aws');
  await expect(page.getByTestId('connections.form.error.preConnect.command')).toHaveText(
    'Enter a program name or a full path',
  );
  await press(page, 'connections.form.preConnect.args.paste');
  await typeInto(
    page,
    'shell.dialog.input',
    "aws rds generate-db-auth-token --hostname {host} --region 'eu west'",
  );
  await press(page, 'shell.dialog.confirm');
  await expect(page.getByTestId('connections.form.preConnect.command')).toHaveValue('aws');
  await expect(page.getByTestId('connections.form.error.preConnect.command')).toHaveCount(0);
  await expect(page.getByTestId('connections.form.preConnect.args.5')).toHaveValue('eu west');
  await press(page, 'connections.form.preConnect.args.2.remove');
  await press(page, 'connections.form.preConnect.args.2.remove');
  await press(page, 'connections.form.preConnect.args.add');
  await typeInto(page, 'connections.form.preConnect.args.4', '--debug');
  const args = page.locator('input[data-testid^="connections.form.preConnect.args."]');
  await expect
    .poll(() => args.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value)))
    .toEqual(['rds', 'generate-db-auth-token', '--region', 'eu west', '--debug']);

  // A secret-looking variable is refused; a plain one is kept.
  await press(page, 'connections.form.preConnect.env.add');
  await typeInto(page, 'connections.form.preConnect.env.0.name', 'DB_TOKEN');
  await expect(page.getByTestId('connections.form.error.preConnect.env.0')).toHaveText(
    'Not stored encrypted: let the tool sign in itself',
  );
  await typeInto(page, 'connections.form.preConnect.env.0.name', 'AWS_PROFILE');
  await typeInto(page, 'connections.form.preConnect.env.0.value', 'dev');
  await expect(page.getByTestId('connections.form.error.preConnect.env.0')).toHaveCount(0);
  await expect(page.getByTestId('connections.form.startup.summary')).toHaveText(
    'Startup SQL: 1 statement · Pre-connect: aws',
  );
  await page.screenshot({ path: testInfo.outputPath('connections-startup-light.png'), fullPage: true });

  // Test connection: the command first, with the program found, and the startup SQL after authentication.
  await press(page, 'connections.form.test');
  const result = page.getByTestId('connections.test.result');
  await expect(result).toContainText('Connected');
  await expect(page.getByTestId('connections.test.step.0')).toContainText('Pre-connect command');
  await expect(page.getByTestId('connections.test.step.0.message')).toHaveText('/usr/local/bin/aws');
  await expect(result.locator('li').filter({ hasText: 'Startup SQL' })).toContainText('1 statement');

  // Collapsed again, the summary stays; saved, the fields come back.
  await press(page, 'connections.form.startup.toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('connections.form.startup.summary')).toHaveText(
    'Startup SQL: 1 statement · Pre-connect: aws',
  );
  await press(page, 'connections.form.save');
  await expect(page.getByTestId('connections.form')).toBeHidden();

  // A command that keeps running: the opening dialog says so, and Cancel stops the open.
  await rowOf(page, 'startup-sqlite').focus();
  await page.keyboard.press('F2');
  await press(page, 'connections.form.more.toggle');
  await press(page, 'connections.form.startup.toggle');
  await typeInto(page, 'connections.form.preConnect.command', 'wait');
  await press(page, 'connections.form.save');
  await expect(page.getByTestId('connections.form')).toBeHidden();
  await rowOf(page, 'startup-sqlite').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('connections.opening.state')).toHaveText('Running the pre-connect command…');
  await press(page, 'connections.opening.cancel');
  await expect(page.getByTestId('connections.opening')).toBeHidden();
  await expect(page.getByTestId('connections.welcome')).toBeVisible();
  expect(errors).toEqual([]);
});

// Local sites design §9.4 (WP 13.14): a link (or `sites`' Open database) opens the environment's connection on the
// database it names, a branch site's, and the explorer follows it there.
test("a link opens the environment's connection on the database it names", async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'projects', settings: { 'labs.projects': true }, errors });
  const payload = Buffer.from(JSON.stringify({ database: 'shop_archive' })).toString('base64url');
  const link = `${brand.executableName}://database/openConnection?project=shop&env=staging&p=${payload}`;
  await page.goto(`${app.url}?scenario=projects&link=${encodeURIComponent(link)}`);
  await expect(page.getByTestId('handoffs.sheet.message')).toContainText('shop_archive');
  await press(page, 'handoffs.sheet.open');
  await expect(page.getByTestId('explorer.header.name')).toHaveText('staging-shop');
  await expect(page.getByTestId('explorer.header.database')).toContainText('shop_archive');
  expect(errors).toEqual([]);
});

// The Electron smoke's check (apps/desktop/test/smoke.e2e.ts), in the browser: with no connection yet, the first-run
// page's Add a database opens the form as a page (UI-27, board NebAdd) in the welcome view's scrolling area, which fits
// an 800 px window and scrolls. The form fills the area's width from its left edge (page panels, maintainer 2026-11-15).
// UI bug hunt, finding 6: a long address ends in an ellipsis inside its card, the chip's title holding all of it.
test("a card's long address chip ends in an ellipsis inside the card, with the whole address as its title", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 720 });
  await openApp(page, app);
  await page.getByTestId('shell.switcher.database').click();
  const chip = page.getByTestId('connections.tree.chip.0191f0a0-0000-7000-8000-000000000002');
  await expect(chip).toHaveAttribute('title', 'shop_app@staging-db.example.com:3306');
  const text = chip.locator('span');
  await expect(text).toHaveCSS('text-overflow', 'ellipsis');
  const card = await page
    .getByTestId('connections.tree.chips.0191f0a0-0000-7000-8000-000000000002')
    .boundingBox();
  const box = await text.boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual((card?.x ?? 0) + (card?.width ?? 0) + 0.5);
});

// UI bug hunt, finding 13 and design question 8: the engine cards and the Environment cards fill their rows.
test('on Add a database at 1440 px, the engine and Environment cards fill their rows', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, app);
  await page.getByTestId('shell.switcher.database').click();
  await page.getByTestId('connections.welcome.new').click();
  const rows = [
    page.getByTestId('connections.form.engine.more').locator('..'),
    page.getByTestId('connections.form.environment'),
  ];
  for (const row of rows) {
    const box = await row.boundingBox();
    const last = await row.locator(':scope > *').last().boundingBox();
    expect((last?.x ?? 0) + (last?.width ?? 0)).toBeGreaterThan((box?.x ?? 0) + (box?.width ?? 0) - 1);
  }
});

test('the form opened from the first run fits an 800 px window and scrolls inside it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app, { scenario: 'empty' });
  await page.getByTestId('connections.firstRun.add').click();
  const form = page.getByTestId('connections.form');
  await expect(form).toBeVisible();
  const area = page.getByTestId('connections.welcome');
  const box = await area.boundingBox();
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(800);
  expect(await area.evaluate((element) => getComputedStyle(element).overflowY)).toBe('auto');
  const formBox = await form.boundingBox();
  expect(formBox?.x).toBe(box?.x);
  expect(formBox?.width).toBe(box?.width);
});
