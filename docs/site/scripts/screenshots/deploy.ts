import type { Page } from 'playwright';

import { chooseShop, framed, settle, SHOP_PROJECT, waitOutToast, type Scene } from './harness.ts';

// The deploy applet's targets, deploys, releases, recipe and logs (the deploy/ pages). Every scene starts on the mock's
// `deploy` scenario, as packages/app/test/browser/deploy.spec.ts does. There, shop's Staging deploys develop to
// shop-staging, whose recipe this machine has allowed: three releases and two runs of this machine's, one live and one
// failed. Production deploys main to shop-prod, whose recipe this machine hasn't allowed yet, which a teammate's
// abandoned deploy still locks, and whose deploys the project file's team floor blocks. Fleet deploys main to web-1
// and web-2, at the team floor's type to confirm. So the deploy scenes show Staging, and Fleet for the typed rung.

type Environment = 'staging' | 'production' | 'fleet';

/** Makes shop · `environment` the window's Project and shows the deploy applet on it. */
async function openDeploy(page: Page, environment: Environment): Promise<void> {
  if (environment === 'fleet') {
    // chooseShop knows the three environments every scenario has; Fleet is the deploy scenario's own.
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${SHOP_PROJECT}`).click();
    await page.getByTestId('projects.environment.trigger').click();
    await page.getByTestId('projects.environment.fleet').click();
    await page.getByTestId('projects.environment.menu').waitFor({ state: 'detached' });
  } else await chooseShop(page, environment);
  await page.getByTestId('shell.switcher.deploy').click();
  await page.getByTestId(`deploy.target.${environment}`).waitFor();
}

/** Opens a tab of the shown environment's page, or the .env page (`environment`) from its ··· menu. */
async function showTab(page: Page, tab: string): Promise<void> {
  if (tab === 'environment') {
    await page.getByTestId('deploy.toolbar.more').click();
    await page.getByTestId('deploy.toolbar.envFile').click();
    return;
  }
  await page.getByTestId(`deploy.tabs.${tab === 'smoke' ? 'checks' : tab}`).click();
}

/**
 * Starts a deploy of the shown environment from the sheet, at its branch, and waits for its plan page, and for the
 * "ready for your approval" notification's toast to go, so it doesn't cover the plan.
 */
async function prepare(page: Page): Promise<void> {
  await page.getByTestId('deploy.toolbar.deploy').click();
  await page.getByTestId('deploy.sheet.start').click();
  await page.getByTestId('deploy.plan').waitFor({ timeout: 30_000 });
  await waitOutToast(page);
}

/** A deploy to Staging waiting for approval: its plan page, what happens when you deploy, step by step. */
async function stagingPlan(page: Page): Promise<void> {
  await openDeploy(page, 'staging');
  await prepare(page);
  await settle(page);
}

export const SCENES: Scene[] = [
  {
    // The section's picture of the applet (deploy/index.md).
    name: 'deploy-plan',
    scenario: 'deploy',
    run: stagingPlan,
  },
  framed(
    ['deploy.plan'],
    {
      name: 'deploy-plan-detail',
      scenario: 'deploy',
      lightOnly: true,
      async run(page) {
        await stagingPlan(page);
        // The migrations' SQL, unfolded under its step, and the commits with the steps so far and the build log.
        await page.getByTestId('deploy.plan.sql.toggle').click();
        await page.getByTestId('deploy.plan.statement.0').waitFor();
        await page.getByTestId('deploy.plan.commitList').waitFor();
        await page.getByTestId('deploy.plan.buildLog').click();
        await settle(page);
      },
    },
    0,
  ),
  framed(['projects.confirm'], {
    // Fleet, whose team floor asks to type the environment's key.
    name: 'deploy-confirm',
    scenario: 'deploy',
    lightOnly: true,
    async run(page) {
      await openDeploy(page, 'fleet');
      await prepare(page);
      await page.getByTestId('deploy.plan.approve').click();
      await page.getByTestId('projects.confirm.typed').waitFor();
      await settle(page);
    },
  }),
  {
    name: 'deploy-target',
    scenario: 'deploy',
    lightOnly: true,
    async run(page) {
      await openDeploy(page, 'staging');
      await page.getByTestId('deploy.activity.row.dep_seed_staging_2').waitFor();
      await settle(page);
    },
  },
  framed(
    ['deploy.checks'],
    {
      // Production: every check passes but the lock, which a teammate's abandoned deploy still holds. A taller window,
      // so the tab shows every check.
      name: 'deploy-checks',
      scenario: 'deploy',
      lightOnly: true,
      async run(page) {
        await page.setViewportSize({ width: 1280, height: 960 });
        await openDeploy(page, 'production');
        // Review and allow… (the mock answers main's box with yes), then Run checks from the header's ··· menu, which
        // opens the Checks tab; the checks that pass fold into one line, opened here.
        await page.getByTestId('deploy.approval.review').click();
        await page.getByTestId('deploy.approval').waitFor({ state: 'detached' });
        await page.getByTestId('deploy.toolbar.more').click();
        await page.getByTestId('deploy.toolbar.checks').click();
        await page.getByTestId('deploy.checks.breakLock').waitFor();
        await page.getByTestId('deploy.checks.passed.toggle').click();
        await page.getByTestId('deploy.checks.row.current').waitFor();
        await settle(page);
      },
    },
    0,
  ),
  {
    name: 'deploy-releases',
    scenario: 'deploy',
    lightOnly: true,
    async run(page) {
      await openDeploy(page, 'staging');
      await showTab(page, 'releases');
      await page.getByTestId('deploy.releases.current').waitFor();
      await page.getByTestId('deploy.releases.historyFold.toggle').click();
      await page.getByTestId('deploy.releases.history').waitFor();
      await settle(page);
    },
  },
  framed(
    ['deploy.recipe'],
    {
      // A tall window, so the form shows down to the environments.
      name: 'deploy-recipe',
      scenario: 'deploy',
      lightOnly: true,
      async run(page) {
        await page.setViewportSize({ width: 1280, height: 1400 });
        await openDeploy(page, 'staging');
        await showTab(page, 'recipe');
        // The form, behind Edit recipe since the tab opens on the saved recipe's summary (UI-31).
        await page.getByTestId('deploy.recipe.edit').click();
        await page.getByTestId('deploy.recipe.repository').waitFor();
        await page.getByTestId('deploy.recipe.env.staging.path').waitFor();
        await settle(page);
      },
    },
    0,
  ),
  framed(
    ['deploy.recipe'],
    {
      // Uploading the code (deploy/upload.md): the top of Staging's recipe, with Code comes from set to This machine
      // uploads.
      name: 'deploy-upload',
      scenario: 'deploy',
      lightOnly: true,
      async run(page) {
        await openDeploy(page, 'staging');
        await showTab(page, 'recipe');
        // The form, behind Edit recipe since the tab opens on the saved recipe's summary (UI-31).
        await page.getByTestId('deploy.recipe.edit').click();
        await page.getByTestId('deploy.recipe.repository').waitFor();
        await page.getByTestId('deploy.recipe.source.upload').click();
        await page.getByTestId('deploy.recipe.repository').waitFor({ state: 'detached' });
        await settle(page);
      },
    },
    0,
  ),
  {
    // Staging: Production has no site, so no nginx logs.
    name: 'deploy-logs',
    scenario: 'deploy',
    lightOnly: true,
    async run(page) {
      await openDeploy(page, 'staging');
      await showTab(page, 'logs');
      // The app's logs, then PHP-FPM's beside them (board OrbLogs: Deploys, The app and nginx are separate views).
      await page.getByTestId('deploy.logs.segment.app').click();
      const view = page.getByTestId('deploy.logs.view');
      await view.getByText('Order 1043 paid').first().waitFor();
      await page.getByTestId('deploy.logs.source.phpFpm').click();
      await view.getByText('pm.max_children').first().waitFor();
      // Following, each followed log sends the mock's one new line, at once.
      await page.getByTestId('deploy.logs.follow').click();
      await view.getByText('Order 1044 paid').first().waitFor();
      await page.waitForTimeout(500);
      await settle(page);
    },
  },
  {
    // Staging, whose server holds a .env; its deploy key made in the scene.
    name: 'deploy-environment',
    scenario: 'deploy',
    lightOnly: true,
    async run(page) {
      await openDeploy(page, 'staging');
      await showTab(page, 'environment');
      await page.getByTestId('deploy.env.key.DB_PASSWORD').waitFor();
      await page.getByTestId('deploy.repoKey.create').click();
      await page.getByTestId('projects.confirm.run').click();
      await page.getByTestId('projects.confirm').waitFor({ state: 'detached' });
      await page.getByTestId('deploy.repoKey.host').waitFor();
      await settle(page);
    },
  },
];
