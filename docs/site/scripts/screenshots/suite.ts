import { readFileSync } from 'node:fs';

import type { Page } from 'playwright';

import {
  blur,
  chooseShop,
  openProdEu,
  openTable,
  rest,
  SHOP_PROJECT,
  USERS_SCRATCHPAD,
  type Scene,
} from './harness.ts';

// What spans the applets: Home, the window, the command palette, Projects, Servers, the safety ladder and settings
// (the guide/ pages and getting-started.md).

const SHOP_PROD_SERVER = '0191f0a0-0000-7000-8000-00000000c001';

/** Links use the executable's name as their scheme; read it from brand.json, as the app does. */
const SCHEME = (
  JSON.parse(readFileSync(new URL('../../../../packages/brand/brand.json', import.meta.url), 'utf8')) as {
    executableName: string;
  }
).executableName;

// Pages and dialogs are clipped to themselves, so they stay readable at the docs' width: Settings (UI design pass §2)
// and the Projects page (UI-9) are pages in the main area, which they fill, left-aligned, since 2026-11-15.
const PAGE = { testIds: ['shell.page'], pad: 0 };
const PICKER_MENU = { x: 0, y: 0, width: 480, height: 520 };

/** Opens the Projects page on shop, from its list. */
async function showOverview(page: Page): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId('projects.picker.manage').click();
  await page.getByTestId('projects.overview').waitFor();
  await page.getByTestId(`projects.overview.project.${SHOP_PROJECT}`).click();
  await page.getByTestId('projects.overview.environment.production').waitFor();
}

/** Opens Settings at a section: its page, scrolled to the section when the page holds several (UI design pass §2). */
async function showSettings(page: Page, section: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Comma');
  await page.getByTestId('settings.view').waitFor();
  // A click, so the focus leaves the search field without drawing a focus ring.
  await page
    .locator(
      `[data-testid="settings.sections.${section}"], [data-testid^="settings.sections."][data-sections~="${section}"]`,
    )
    .first()
    .click();
  const body = page.getByTestId(`settings.section.${section}`);
  await body.waitFor();
  // A section on an applet's page is scrolled to; a page of its own starts at its header.
  if ((await page.getByTestId(`settings.sections.${section}`).count()) === 0)
    await body.evaluate((el) => el.scrollIntoView({ block: 'start' }));
}

/** One scene per Settings section, named settings-<section id>. */
function settingsScene(
  section: string,
  extra: Partial<Scene> = {},
  then?: (page: Page) => Promise<void>,
): Scene {
  return {
    name: `settings-${section}`,
    frame: PAGE,
    ...extra,
    async run(page) {
      await showSettings(page, section);
      await then?.(page);
      await rest(page);
    },
  };
}

export const SCENES: Scene[] = [
  // Home (guide/home.md, getting-started.md).
  {
    name: 'home',
    scenario: 'projects',
    home: true,
    async run(page) {
      await page.getByTestId('projects.picker.trigger').click();
      await page.getByTestId(`projects.picker.project.${SHOP_PROJECT}`).click();
      await page.getByTestId('home.header').waitFor();
      await page.locator('[data-testid^="home.event."]').first().waitFor();
      await rest(page);
    },
  },
  {
    name: 'home-first-run',
    scenario: 'empty',
    home: true,
    async run(page) {
      await page.getByTestId('home.empty').waitFor();
      await rest(page);
    },
  },

  // The window (guide/window.md): shop · Production, prod-eu open on a table.
  {
    name: 'window',
    scenario: 'projects',
    async run(page) {
      await chooseShop(page, 'production');
      await openProdEu(page);
      await openTable(page, 'public', 'orders');
      // Closes the tooltip a focused control may show.
      await blur(page);
      await page.locator('[role="tooltip"]').waitFor({ state: 'detached' });
      await rest(page);
    },
  },
  {
    name: 'status-bar',
    lightOnly: true,
    scenario: 'projects',
    // A narrow window, so the bar's items stay legible at the docs' width.
    clip: { x: 0, y: 540, width: 720, height: 260 },
    async run(page) {
      await page.setViewportSize({ width: 720, height: 800 });
      await openProdEu(page);
      await rest(page);
    },
  },
  {
    // The sidebar's Notifications line (UI-10), with its list open beside it.
    name: 'notifications',
    lightOnly: true,
    scenario: 'projects',
    // The sidebar's lines from Search to Settings, and the list, wider since its v2 design (UI-33).
    frame: { testIds: ['shell.nav.search', 'shell.switcher.settings', 'notifications.list'], pad: 16 },
    async run(page) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.getByTestId('shell.nav.notifications').click();
      await page.getByTestId('notifications.list').waitFor();
      await rest(page);
    },
  },

  // The command palette and links (guide/command-palette.md).
  {
    name: 'command-palette',
    scenario: 'projects',
    frame: { testIds: ['shell.palette'], pad: 24 },
    async run(page) {
      await chooseShop(page, 'staging');
      await page.keyboard.press('ControlOrMeta+K');
      await page.getByTestId('shell.palette.scope').waitFor();
    },
  },
  {
    name: 'link-sheet',
    lightOnly: true,
    scenario: 'projects',
    frame: { testIds: ['handoffs.sheet'], pad: 24 },
    async run(page) {
      const link = `${SCHEME}://shell/openTimeline?project=shop&env=production`;
      const url = new URL(page.url());
      url.searchParams.set('link', link);
      await page.goto(url.toString());
      await page.getByTestId('handoffs.sheet').waitFor();
      await rest(page);
    },
  },

  // Projects and environments (guide/projects.md).
  {
    name: 'project-picker',
    lightOnly: true,
    scenario: 'projects',
    clip: PICKER_MENU,
    async run(page) {
      await page.getByTestId('projects.picker.trigger').click();
      await page.getByTestId('projects.picker.menu').waitFor();
      await rest(page);
    },
  },
  {
    name: 'environment-picker',
    lightOnly: true,
    scenario: 'projects',
    clip: PICKER_MENU,
    async run(page) {
      await chooseShop(page, 'staging');
      await page.getByTestId('projects.environment.trigger').click();
      await page.getByTestId('projects.environment.menu').waitFor();
      await rest(page);
    },
  },
  {
    name: 'open-folder',
    scenario: 'projects',
    frame: { testIds: ['projects.openFolder'], pad: 24 },
    async run(page) {
      await page.getByTestId('projects.picker.trigger').click();
      await page.getByTestId('projects.picker.openFolder').click();
      await page.getByTestId('shell.dialog.input').fill('/Users/dev/Code/blog');
      await page.getByTestId('shell.dialog.confirm').click();
      await page.getByTestId('projects.openFolder').waitFor();
      await page.keyboard.press('End'); // the name field opens selected
      await rest(page);
    },
  },
  {
    name: 'projects-overview',
    lightOnly: true,
    scenario: 'projects',
    // A taller window, so the page shows all three environments.
    frame: PAGE,
    async run(page) {
      await page.setViewportSize({ width: 1280, height: 960 });
      await showOverview(page);
      // Down to Production, whose server link is the last one.
      await page
        .getByTestId('projects.overview.environment.production')
        .evaluate((el) => el.scrollIntoView({ block: 'end' }));
      await rest(page);
    },
  },
  {
    name: 'projects-environments',
    lightOnly: true,
    scenario: 'projects',
    frame: PAGE,
    async run(page) {
      await showOverview(page);
      await page.getByTestId('projects.overview.editEnvironments').click();
      await page.getByTestId('projects.environments.editor').waitFor();
      await rest(page);
    },
  },
  {
    name: 'projects-timeline',
    lightOnly: true,
    scenario: 'projects',
    frame: PAGE,
    async run(page) {
      await showOverview(page);
      await page.getByTestId('projects.page.header.more').click();
      await page.getByTestId('projects.overview.timeline').click();
      await page.locator('[data-testid^="projects.timeline.entry."]').first().waitFor();
      await rest(page);
    },
  },

  // Servers (guide/servers.md).
  {
    name: 'server-form',
    lightOnly: true,
    scenario: 'projects',
    frame: { testIds: ['projects.servers.form'], pad: 16 },
    async run(page) {
      // A taller window, so the v2 form (UI-32) shows down to its buttons.
      await page.setViewportSize({ width: 1280, height: 1000 });
      await showSettings(page, 'servers');
      await page.getByTestId('projects.servers.new').click();
      await page.getByTestId('projects.servers.form').waitFor();
      await page.getByTestId('projects.servers.form.name').fill('shop-staging');
      await page.getByTestId('projects.servers.form.host').fill('staging.shop.example.com');
      await page.getByTestId('projects.servers.form.user').fill('deploy');
      // Sign in with: a segmented choice since the v2 form (UI-32).
      await page.getByTestId('projects.servers.form.auth.agent').click();
      await page.getByTestId('projects.servers.form.environment').selectOption('staging');
      await page.getByTestId('projects.servers.form.addJump').click();
      await page.getByTestId('projects.servers.form.jump.0.alias').fill('bastion-eu');
      await page.getByTestId('projects.servers.form.name').focus();
      await page.getByTestId('projects.servers.form.name').blur();
      await rest(page);
    },
  },

  // The safety ladder (guide/safety.md): a code run on shop · Production asks first.
  {
    name: 'safety-ladder-confirm',
    scenario: 'code',
    frame: { testIds: ['projects.confirm'], pad: 24 },
    async run(page) {
      await chooseShop(page, 'production');
      await page.getByTestId('shell.switcher.code').click();
      await page.getByTestId(`code.sidebar.item.${USERS_SCRATCHPAD}`).click();
      await page.getByTestId('code.toolbar.run').click();
      await page.getByTestId('projects.confirm').waitFor();
      await rest(page);
    },
  },

  // Settings (guide/settings.md, guide/servers.md, guide/safety.md): one scene per section, in the app's order.
  settingsScene('general'),
  // Scrolled to the dark theme cards, with the custom theme Midnight and the theme actions under them.
  settingsScene('appearance', { scenario: 'themes' }, async (page) => {
    await page.getByTestId('settings.themes.dark').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  }),
  settingsScene('editor', { lightOnly: true }),
  settingsScene('grid', { lightOnly: true }),
  settingsScene('connections', { lightOnly: true }),
  settingsScene('safety', { lightOnly: true }),
  {
    // With shop active, so the section lists the team floors its project file sets.
    name: 'settings-protection',
    lightOnly: true,
    scenario: 'projects',
    frame: PAGE,
    async run(page) {
      await chooseShop(page, 'production');
      await showSettings(page, 'protection');
      await rest(page);
    },
  },
  settingsScene('history', { lightOnly: true }),
  settingsScene('servers', { scenario: 'projects' }, async (page) => {
    // Test is in the row's ··· menu since the v2 page (UI-32).
    await page.getByTestId(`projects.servers.more.${SHOP_PROD_SERVER}`).click();
    await page.getByTestId(`projects.servers.test.${SHOP_PROD_SERVER}`).click();
    await page.getByTestId(`projects.servers.testOk.${SHOP_PROD_SERVER}`).waitFor();
  }),
  settingsScene('transfer', { lightOnly: true }),
  settingsScene('keymap', { lightOnly: true }),
  settingsScene('code', { lightOnly: true }),
  settingsScene('privacy', { lightOnly: true }, async (page) => {
    await page.getByTestId('settings.privacy.secretStorage').waitFor();
  }),
  settingsScene('network', { lightOnly: true }, async (page) => {
    await page.getByTestId('network.row').or(page.getByTestId('network.empty')).first().waitFor();
  }),
];
