import type { Locator, Page } from 'playwright';

import { blur, chooseShop, framed, rest, SHOP_PROJECT, type Scene } from './harness.ts';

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

/** Opens a tab of the shown target. */
async function showTab(page: Page, tab: string): Promise<void> {
  await page.getByTestId(`deploy.tabs.${tab}`).click();
}

/** The run's state pill once it reads `state`. */
const runState = (page: Page, state: string): Locator =>
  page.getByTestId('deploy.run.state').filter({ hasText: state });

/** Starts a deploy of the shown environment from the sheet, at the environment's branch, and waits for its plan. */
async function prepare(page: Page): Promise<void> {
  await page.getByTestId('deploy.toolbar.deploy').click();
  await page.getByTestId('deploy.sheet.start').click();
  await runState(page, 'Waiting for approval').waitFor({ timeout: 30_000 });
  await page.getByTestId('deploy.plan').waitFor();
}

/** Nothing hovered, nothing focused. */
async function settle(page: Page): Promise<void> {
  await blur(page);
  await rest(page);
}

/**
 * Steps the paused clock 10 ms at a time until `target` shows (at most a minute of the page's time). The clock stays
 * paused, so the run waits there for the picture.
 */
async function stepUntil(page: Page, target: Locator): Promise<void> {
  for (let step = 0; step < 6000 && !(await target.isVisible()); step++) await page.clock.runFor(10);
  await target.waitFor({ timeout: 5_000 });
}

/** A deploy to Staging waiting for approval: its steps so far, the plan and the log. */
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
        await page.getByTestId('deploy.plan.commits').click();
        await page.getByTestId('deploy.plan.commitList').waitFor();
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
        // Review and allow… (the mock answers main's box with yes), so the tab sits under the toolbar.
        await page.getByTestId('deploy.approval.review').click();
        await page.getByTestId('deploy.approval').waitFor({ state: 'detached' });
        await page.getByTestId('deploy.toolbar.checks').click();
        await page.getByTestId('deploy.checks.row.current').waitFor();
        await page.getByTestId('deploy.checks.breakLock').waitFor();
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
        await page.getByTestId('deploy.recipe.repository').waitFor();
        await page.getByTestId('deploy.recipe.env.staging.path').waitFor();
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
      const view = page.getByTestId('deploy.logs.view');
      await view.getByText('Order 1043 paid').first().waitFor();
      await page.getByTestId('deploy.logs.source.nginxError').click();
      await view.getByText('upstream timed out').first().waitFor();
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
  {
    // Fleet's deploy at the barrier: web-1 migrates while web-2 waits to switch with it. The clock pauses before the
    // deploy starts and steps from there, so the run's times read the same on every take, and it stays paused at the
    // barrier for the picture.
    name: 'deploy-several',
    scenario: 'deploy',
    lightOnly: true,
    liveClock: true,
    async run(page) {
      await openDeploy(page, 'fleet');
      await page.getByTestId('deploy.toolbar.deploy').click();
      await page.getByTestId('deploy.sheet.start').waitFor();
      await page.clock.pauseAt(new Date('2026-10-14T11:00:00Z'));
      await page.getByTestId('deploy.sheet.start').click();
      await stepUntil(page, runState(page, 'Waiting for approval'));
      await page.getByTestId('deploy.plan.approve').click();
      await stepUntil(page, page.getByTestId('projects.confirm.typed'));
      await page.getByTestId('projects.confirm.typed').fill('fleet');
      await page.getByTestId('projects.confirm.run').click();
      await stepUntil(page, page.getByTestId('deploy.run.barrier'));
      await settle(page);
    },
  },
];
