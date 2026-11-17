import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { DEFAULT_SAFETY_LADDER, type Settings } from '@suite/contracts';

import { openApp, test, type MockApp } from './_harness';

// WP 15.5 (deploy applet design §4, §5 "Browser"; UI design pass, boards OrbEnv and OrbPlan): the deploy applet on the
// mock's `deploy` scenario. The empty states; the recipe approval (main's box, the coordinator's change to D3); recipe
// validation and save; a deploy streaming its steps to a plan with a destructive statement flagged, approved through
// the ladder's dialog; the typed dialog; discard and cancel; a rollback; a keyboard-only walk; axe in Graphite and
// Graphite Light × crisp and soft, with screenshots to test-results/ for the pull request. WP 15.15c (deploy Phase 2
// plan PR 16): the Recipe form's worker and cron lines refused as review focus 1 says; the write-only .env editor and
// the deploy key; a run on several Servers that fails after the switch, and Roll back all; Home's Recent deploys.
// Deploy Phase 2 plan PR 7: a failed run's Investigate row, whose changed .env keys are names only. PR 18: the Recipe
// form's source, upload from this machine.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';

/** Opens the app on the `deploy` scenario, makes shop active at `environment` when asked, and shows the applet. */
async function openDeploy(
  page: Page,
  options: { environment?: string | null; settings?: Partial<Settings> } = {},
): Promise<void> {
  await openApp(page, app, { scenario: 'deploy', settings: options.settings ?? {} });
  const environment = options.environment === undefined ? 'staging' : options.environment;
  if (environment !== null) {
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${SHOP}`).click();
    await page.getByTestId('projects.environment.trigger').click();
    await page.getByTestId(`projects.environment.${environment}`).click();
  }
  await page.getByTestId('shell.switcher.deploy').click();
  await expect(page.getByTestId('deploy.workbench')).toBeVisible();
}

/** Starts a deploy of the shown environment from the sheet and waits for its plan page. */
async function prepare(page: Page): Promise<void> {
  await page.getByTestId('deploy.toolbar.deploy').click();
  await page.getByTestId('deploy.sheet.start').click();
  await expect(page.getByTestId('deploy.plan')).toBeVisible();
}

/** Shows a tab of the environment's page (UI design pass, board OrbEnv), or the .env page from its ··· menu. */
async function showTab(page: Page, tab: 'releases' | 'recipe' | 'environment'): Promise<void> {
  if (tab === 'environment') {
    await page.getByTestId('deploy.toolbar.more').click();
    await page.getByTestId('deploy.toolbar.envFile').click();
    return;
  }
  await page.getByTestId(`deploy.tabs.${tab}`).click();
}

/** The recipe's form: the tab opens on its summary, and Edit opens the form. */
async function editRecipe(page: Page): Promise<void> {
  await showTab(page, 'recipe');
  await page.getByTestId('deploy.recipe.edit').click();
}

/** The personal ladder with the deploy rung of staging set to `rung`. */
function stagingDeploy(rung: 'typed' | 'confirm'): Partial<Settings> {
  const ladder = structuredClone(DEFAULT_SAFETY_LADDER) as Settings['safety.ladder'];
  ladder.staging = { ...ladder.staging, deploy: rung };
  return { 'safety.ladder': ladder };
}

// The sidebar's Project switcher belongs to the projects feature, which its own specs check (its Staging and
// Production pills are reported to the coordinator from this WP).
const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).exclude('[data-testid="projects.picker.trigger"]').analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('the empty states say what belongs here, with one action', async ({ page }) => {
  await openDeploy(page, { environment: null });
  await expect(page.getByTestId('deploy.empty.noProject')).toContainText('Deploys belong to a Project.');
  await expect(page.getByTestId('deploy.empty.noProject.action')).toHaveText('Choose a Project…');
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('deploy.sidebar.target.local').click();
  await expect(page.getByTestId('deploy.empty.noSettings')).toContainText(
    'doesn’t say where Local deploys to',
  );
  // Said once, with its fix (the hunt of 2026-11-18): not again under the title.
  await expect(page.getByTestId('deploy.toolbar.disabledReason')).toHaveCount(0);
  await page.getByTestId('deploy.empty.noSettings.action').click();
  await expect(page.getByTestId('deploy.recipe.env.local.path')).toBeVisible();
  expect(await serious(page)).toEqual([]);
});

// The hunt of 2026-11-18, finding 8: at the smallest window an environment's tabs scroll sideways inside its page
// instead of running past its edge, so Push to deploy stays whole and can be reached.
test('at the smallest window an environment’s tabs scroll inside its page, and the last one can be reached', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await openDeploy(page, { environment: 'production' });
  const target = page.getByTestId('deploy.target.production');
  const box = await target.boundingBox();
  const list = page.getByTestId('deploy.tabs.activity').locator('xpath=..');
  const tabs = await list.boundingBox();
  expect(tabs!.x + tabs!.width).toBeLessThanOrEqual(box!.x + box!.width);
  expect(await target.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
  expect(await list.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await page.getByTestId('deploy.tabs.ci').click();
  await expect(page.getByTestId('deploy.tabs.ci')).toHaveAttribute('data-state', 'active');
});

test('the list of environments says each one’s state, and the page says what is live, where and the rung', async ({
  page,
}) => {
  await openDeploy(page);
  await expect(page.getByTestId('deploy.sidebar.target.staging.state')).toHaveText('Failed');
  await expect(page.getByTestId('deploy.toolbar.where')).toHaveText('shop-staging · /var/www/shop-staging');
  await expect(page.getByTestId('deploy.toolbar.rung')).toHaveText('Deploys: confirm');
  await expect(page.getByTestId('deploy.toolbar.live')).toContainText('develop');
});

// UI-8 follow-up (board OrbEnv, deploy.pending): what waits on develop, the destructive migration flagged on its
// commit, on the Overview tab; no "← Staging" over Staging's own name.
test('the environment page lists what waits to go out on its Overview, and its tabs leave and come back', async ({
  page,
}) => {
  await openDeploy(page);
  const pending = page.getByTestId('deploy.pending');
  await expect(pending).toContainText('Waiting to go out');
  await expect(page.getByTestId('deploy.pending.list').locator('li')).toHaveCount(2);
  await expect(page.getByTestId('deploy.pending.destructive')).toHaveText('Deletes data');
  await expect(page.getByTestId('deploy.pending.destructive')).toHaveAttribute(
    'title',
    'Its migration 2026_10_19_084200_drop_legacy_sessions_table can delete data',
  );
  await expect(page.getByTestId('deploy.pending.source')).toHaveText(
    'Listed from this computer’s copy of develop.',
  );
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('deploy.tabs.releases').click();
  await expect(pending).toBeHidden();
  await expect(page.getByTestId('deploy.target.back')).toHaveCount(0);
  await page.getByTestId('deploy.tabs.activity').click();
  await expect(pending).toBeVisible();
});

test('a recipe this machine hasn’t allowed lists its commands, and Review and allow… asks main', async ({
  page,
}) => {
  await openDeploy(page, { environment: 'production' });
  await expect(page.getByTestId('deploy.approval.commands')).toContainText('npm ci && npm run build');
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('deploy.approval.review').click();
  await expect(page.getByTestId('deploy.approval')).toBeHidden();
});

test('the recipe validates inline and saves to the project file', async ({ page }) => {
  await openDeploy(page);
  await editRecipe(page);
  await page.getByTestId('deploy.recipe.php').fill('eight');
  await expect(page.getByTestId('deploy.recipe.php.error')).toHaveText('A PHP version such as 8.3.');
  await expect(page.getByTestId('deploy.recipe.php')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('deploy.recipe.save')).toBeDisabled();
  await page.getByTestId('deploy.recipe.env.staging.path').fill('relative');
  await expect(page.getByTestId('deploy.recipe.env.staging.path.error')).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('deploy.recipe.php').fill('8.4');
  await page.getByTestId('deploy.recipe.env.staging.path').fill('/var/www/shop-staging');
  await page.getByTestId('deploy.recipe.save').click();
  await expect(page.getByText(/^Saved to .*project\.json$/)).toBeVisible();
});

test('the recipe can upload from this machine instead of a fetch on the server (deploy Phase 2 plan PR 18)', async ({
  page,
}) => {
  await openDeploy(page);
  await editRecipe(page);
  await expect(page.getByTestId('deploy.recipe.repository')).toBeVisible();
  await page.getByTestId('deploy.recipe.source.upload').click();
  // The server fetches nothing then: no repository to name, and the hint says what goes up.
  await expect(page.getByTestId('deploy.recipe.repository')).toBeHidden();
  await expect(page.getByTestId('deploy.recipe')).toContainText('git’s archive of the commit');
  expect(await serious(page)).toEqual([]);
  // The script strategy can't upload: switching to it fetches again.
  await page.getByTestId('deploy.recipe.strategy.script').click();
  await page.getByTestId('deploy.recipe.strategy.releases').click();
  await expect(page.getByTestId('deploy.recipe.repository')).toBeVisible();
  await page.getByTestId('deploy.recipe.source.upload').click();
  await page.getByTestId('deploy.recipe.save').click();
  await expect(page.getByText(/^Saved to .*project\.json$/)).toBeVisible();
});

test('a deploy streams its steps, flags a destructive migration and goes live once approved', async ({
  page,
}) => {
  await openDeploy(page);
  await prepare(page);
  // What happens, in numbered plain steps, the migrations' one carrying the destructive warning.
  await expect(page.getByTestId('deploy.plan.steps')).toContainText('Switch the site to the new release');
  await expect(page.getByTestId('deploy.plan.migrations')).toContainText('1 destructive');
  // Its SQL folds under the step, the flagged statement first.
  await page.getByTestId('deploy.plan.sql.toggle').click();
  await expect(page.getByTestId('deploy.plan.statement.0')).toContainText('drop table legacy_sessions');
  await expect(page.getByTestId('deploy.plan.statement.0')).toContainText('drop');
  await expect(page.getByTestId('deploy.plan.rung')).toHaveText('Deploys here: confirm (default)');
  // The commits are a list card; the steps so far and the build log open from its Build log.
  await expect(page.getByTestId('deploy.plan.commitList')).toBeVisible();
  await page.getByTestId('deploy.plan.buildLog').click();
  await expect(page.getByTestId('deploy.run.step.fetch')).toHaveAttribute('data-state', 'ok');
  await expect(page.getByTestId('deploy.run.step.build:1')).toContainText('composer install');
  await expect(page.getByTestId('deploy.run.log')).toContainText('$ composer install');
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('deploy.plan.approve').click();
  await expect(page.getByTestId('projects.confirm')).toBeVisible();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.run.state')).toHaveText('Succeeded');
  await expect(page.getByTestId('deploy.run.step.switch')).toHaveAttribute('data-state', 'ok');
  await expect(page.getByTestId('deploy.run.cancel')).toHaveCount(0);
});

test('a typed rung asks for the environment key in the ladder’s dialog', async ({ page }) => {
  await openDeploy(page, { settings: stagingDeploy('typed') });
  await prepare(page);
  await expect(page.getByTestId('deploy.plan.rung')).toHaveText(
    'Deploys here: type to confirm (your setting)',
  );
  await page.getByTestId('deploy.plan.approve').click();
  await expect(page.getByTestId('projects.confirm.typed')).toBeVisible();
  await expect(page.getByTestId('projects.confirm.run')).toBeDisabled();
  await page.getByTestId('projects.confirm.typed').fill('staging');
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.run.state')).toHaveText('Succeeded');
});

test('Discard drops a plan waiting for approval, and Back returns to the environment', async ({ page }) => {
  await openDeploy(page);
  await prepare(page);
  await page.getByTestId('deploy.plan.discard').click();
  await expect(page.getByTestId('deploy.run.state')).toHaveText('Discarded');
  await page.getByTestId('deploy.run.back').click();
  await expect(page.getByTestId('deploy.target.staging')).toBeVisible();
});

test('a failed run names its step, exit code and last lines', async ({ page }) => {
  await openDeploy(page);
  await page.getByTestId('deploy.activity.row.dep_seed_staging_2').click();
  await expect(page.getByTestId('deploy.run.failure')).toContainText('Failed at Build 2');
  await expect(page.getByTestId('deploy.run.failure')).toContainText('exit code 1');
  await expect(page.getByTestId('deploy.run.failedTail')).toBeVisible();
  await expect(page.getByTestId('deploy.run.step.build:2')).toHaveAttribute('data-state', 'failed');
  expect(await serious(page)).toEqual([]);
});

test('a failed run’s Investigate row names the .env keys changed since, never their values', async ({
  page,
}) => {
  await openDeploy(page);
  await page.getByTestId('deploy.activity.row.dep_seed_staging_2').click();
  await expect(page.getByTestId('deploy.run.investigate.database')).toBeVisible();
  await expect(page.getByTestId('deploy.run.investigate.scratchpad')).toBeVisible();
  await page.getByTestId('deploy.run.investigate.envKeys').click();
  const result = page.getByTestId('deploy.run.investigate.envKeys.result');
  await expect(result).toContainText('Added: MAIL_HOST');
  await expect(result).toContainText('Changed: APP_KEY');
  for (const value of ['smtp.example.com', 'base64:', 'staging-db-pass'])
    await expect(page.getByTestId('deploy.run')).not.toContainText(value);
  expect(await serious(page)).toEqual([]);
});

test('rolls back to a kept release through its own plan and approval', async ({ page }) => {
  await openDeploy(page);
  await showTab(page, 'releases');
  const rollback = page.locator('[data-testid^="deploy.releases.rollback."]').first();
  await expect(rollback).toBeVisible();
  await expect(page.getByTestId('deploy.releases.current')).toHaveCount(1);
  await page.getByTestId('deploy.releases.historyFold.toggle').click();
  await expect(page.getByTestId('deploy.releases.history')).toContainText('sam');
  expect(await serious(page)).toEqual([]);
  await rollback.click();
  await expect(page.getByTestId('deploy.plan')).toContainText('Roll Staging back to');
  await page.getByTestId('deploy.plan.approve').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.run.state')).toHaveText('Succeeded');
});

test('checks run on the server and offer Break lock… for an abandoned lock', async ({ page }) => {
  await openDeploy(page, { environment: 'production' });
  // Run checks is in the environment header's ··· menu.
  await page.getByTestId('deploy.toolbar.more').click();
  await page.getByTestId('deploy.toolbar.checks').click();
  await expect(page.getByTestId('deploy.checks.row.lock')).toContainText('prepared');
  await expect(page.getByTestId('deploy.checks.breakLock')).toBeVisible();
  expect(await serious(page)).toEqual([]);
});

test('the recipe refuses a worker or cron line its file would read as something else', async ({ page }) => {
  await openDeploy(page);
  await editRecipe(page);
  await page
    .getByTestId('deploy.recipe.workers.staging')
    .fill('queue 2 php artisan queue:work --queue=high #fast');
  await page.getByTestId('deploy.recipe.cron.staging').fill('report 0 3 * * * php artisan report --at=50%');
  await expect(page.getByTestId('deploy.recipe.workers.staging.error')).toContainText(
    'Supervisor would cut it',
  );
  await expect(page.getByTestId('deploy.recipe.cron.staging.error')).toContainText(
    'cron reads it as a new line',
  );
  await expect(page.getByTestId('deploy.recipe.save')).toBeDisabled();
});

test('the .env editor is write-only, and the deploy key shows only its public half', async ({ page }) => {
  const secret = 'n3w-secret-for-the-browser';
  await openDeploy(page);
  await showTab(page, 'environment');
  await expect(page.getByTestId('deploy.env.key.DB_PASSWORD')).toBeVisible();
  await page.getByTestId('deploy.env.key.DB_PASSWORD.set').click();
  const value = page.getByTestId('deploy.env.key.DB_PASSWORD.value');
  await expect(value).toHaveAttribute('type', 'password');
  await value.fill(secret);
  await expect(page.getByTestId('deploy.env.summary')).toHaveText('Set DB_PASSWORD');
  await page.getByTestId('deploy.env.bar.action').click();
  await expect(page.getByTestId('projects.confirm')).not.toContainText(secret);
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.env.key.DB_PASSWORD.value')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(secret);
  expect(await serious(page)).toEqual([]);

  await page.getByTestId('deploy.repoKey.create').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.repoKey.public')).toContainText('ssh-ed25519 ');
  await expect(page.getByTestId('deploy.repoKey.fingerprint')).toContainText('SHA256:');
  await expect(page.getByTestId('deploy.repoKey.compare')).toBeVisible();
  await expect(page.getByTestId('deploy.repoKey.host')).toContainText('github.com:22');
  expect(await serious(page)).toEqual([]);
});

test('a run on several Servers that fails after the switch offers Roll back all', async ({ page }) => {
  await openDeploy(page, { environment: 'fleet' });
  await page.getByTestId('deploy.toolbar.deploy').click();
  await page.getByTestId('deploy.sheet.ref').fill('mock/fail-health');
  await page.getByTestId('deploy.sheet.start').click();
  await expect(page.getByTestId('deploy.plan')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('deploy.run.servers')).toContainText('web-1');
  await page.getByTestId('deploy.plan.approve').click();
  await page.getByTestId('projects.confirm.typed').fill('fleet');
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.run.state')).toHaveText('Failed', { timeout: 30_000 });
  await expect(page.getByTestId('deploy.run.partial')).toContainText('web-1');
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('deploy.run.rollbackAll').click();
  // The rollback's plan is a page of its own while it waits for approval (UI design pass, board OrbPlan).
  await expect(page.getByTestId('deploy.plan')).toContainText('back to', { timeout: 30_000 });
});

test("Home's deploy row says how shop's newest run went, and opens the applet", async ({ page }) => {
  await openDeploy(page);
  await page.getByTestId('shell.rail.home').click();
  // The run's line, or once it has gone out, how far its environment is behind (UI-3b).
  await expect(page.getByTestId('home.tool.deploy.state')).toHaveText(/deploy|up to date|behind/i);
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('home.tool.deploy').click();
  await expect(page.getByTestId('deploy.workbench')).toBeVisible();
});

test('works from the keyboard alone', async ({ page }) => {
  await openDeploy(page);
  const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  const mod = mac ? 'Meta' : 'Control';
  // ⌥⌘5 shows the applet from anywhere once review is on the rail before it; ⌥⌘4 until then.
  const digit = (await page.getByTestId('shell.switcher.review').count()) > 0 ? 5 : 4;
  await page.keyboard.press(`${mod}+Alt+1`);
  await expect(page.getByTestId('deploy.workbench')).toHaveCount(0);
  await page.keyboard.press(`${mod}+Alt+${digit}`);
  await expect(page.getByTestId('deploy.workbench')).toBeVisible();
  await page.getByTestId('deploy.sidebar.target.staging').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press(`${mod}+Shift+D`);
  await expect(page.getByTestId('deploy.sheet.ref')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('deploy.plan')).toBeVisible();
  await page.keyboard.press(`${mod}+.`);
  await expect(page.getByTestId('deploy.run.state')).toHaveText('Discarded');
  // The environment page's tabs are a tablist: arrows move between them.
  await page.getByTestId('deploy.run.back').press('Enter');
  await page.getByTestId('deploy.tabs.releases').click();
  await page.getByTestId('deploy.tabs.releases').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('deploy.tabs.recipe')).toHaveAttribute('data-state', 'active');
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  for (const shape of ['crisp', 'soft'] as const) {
    test(`axe and screenshots (${theme}, ${shape})`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
      const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
      await openDeploy(page, {
        settings: { 'appearance.theme': kind, [pick]: theme, 'appearance.shape': shape },
      });
      await expect(page.getByTestId('deploy.activity.row.dep_seed_staging_2')).toBeVisible();
      expect(await serious(page)).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`deploy-activity-${theme}-${shape}.png`) });
      await prepare(page);
      expect(await serious(page)).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`deploy-plan-${theme}-${shape}.png`) });
      await page.getByTestId('deploy.run.back').click();
      await showTab(page, 'recipe');
      await expect(page.getByTestId('deploy.recipe')).toBeVisible();
      expect(await serious(page)).toEqual([]);
      await page.screenshot({
        path: testInfo.outputPath(`deploy-recipe-${theme}-${shape}.png`),
        fullPage: true,
      });
      await showTab(page, 'environment');
      await expect(page.getByTestId('deploy.repoKey.host')).toBeVisible();
      await page.getByTestId('deploy.env.key.APP_KEY.set').click();
      await page.getByTestId('deploy.env.add').click();
      expect(await serious(page)).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`deploy-environment-${theme}-${shape}.png`) });
    });
  }
}
