import { expect, type Page } from '@playwright/test';

// The sites applet's site page (board OutSite v2): its tabs always show as a segmented control, the Overview first; the
// secondary actions sit in the header's ··· menu; the health ladder shows under "N checks pass"; and Run a branch folds
// its plan's steps under "What it will do"; a process row folds its command and last lines under Details; and the
// sidebar's ··· menu opens Runtimes, Native services and System integration (UI-12). Each helper goes there by
// keyboard, so the keyboard-only tests use them too.

/** Waits for the shown site's tabs, which always show beside its header. */
export async function openSiteDetails(page: Page): Promise<void> {
  await expect(page.getByTestId('sites.header')).toBeVisible();
  await expect(page.getByTestId('sites.tabs.logs')).toBeVisible();
}

/** Shows a site's tab, by keyboard. */
export async function siteTab(page: Page, name: string): Promise<void> {
  await openSiteDetails(page);
  await page.getByTestId(`sites.tabs.${name}`).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`sites.tabs.${name}`)).toHaveAttribute('data-state', 'active');
}

/** Opens a process row's Details (its command, port, uptime, restarts and a crash's last lines), unless open. */
export async function showProcessDetails(page: Page, key: string): Promise<void> {
  const toggle = page.getByTestId(`sites.process.${key}.details.toggle`);
  if ((await toggle.getAttribute('aria-expanded')) === 'true') return;
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`sites.process.${key}.details`)).toBeVisible();
}

/** Opens Runtimes, Native services or System integration from the sidebar's ··· menu. */
export async function openSitesPanel(page: Page, panel: 'runtimes' | 'native' | 'system'): Promise<void> {
  await page.getByTestId('sites.sidebar.more').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId(`sites.${panel}.open`).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`sites.${panel}.panel`)).toBeVisible();
}

/** Opens the header's ··· menu. */
export async function openSiteMenu(page: Page): Promise<void> {
  await page.getByTestId('sites.header.more').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
}

/** Picks an item of the header's ··· menu (`share`, `compare`, `runBranch`, `tinker`, `restart`, `openFolder`). */
export async function siteMenu(page: Page, item: string): Promise<void> {
  await openSiteMenu(page);
  await page.getByTestId(`sites.header.${item}`).focus();
  await page.keyboard.press('Enter');
}

/** Shows the health ladder under the footer's "N checks pass". */
export async function showSiteChecks(page: Page): Promise<void> {
  const toggle = page.getByTestId('sites.overview.checks');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}

/** Opens Run a branch's "What it will do": the plan's steps, .env changes and SQL. */
export async function showBranchPlan(page: Page): Promise<void> {
  const toggle = page.getByTestId('sites.branch.plan.more.toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
}
