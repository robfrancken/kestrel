import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import type { Settings } from '@suite/contracts';

import { openApp, test, type MockApp } from './_harness';

// WP 15.19a (deploy Phase 3 plan §3.8, PR 7; DEPLOY-31 to DEPLOY-33): the Server page's Provision tab on the mock's
// `deploy` scenario. old-1 (Ubuntu 22.04) is refused with its fix; fresh-1's form starts from the suggestion; a pasted
// key with options never reaches Plan; half-1 (set up by hand) plans with modules already in place and warnings; a
// module's change set expands with its diff as text; the rung line; a keyboard-only walk; and axe in Graphite and
// Graphite Light × crisp and soft, with screenshots to test-results/ for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const FRESH = '0191f0a0-0000-7000-8000-00000000c201';
const HALF = '0191f0a0-0000-7000-8000-00000000c202';
const OLD = '0191f0a0-0000-7000-8000-00000000c203';
const CI_KEY = 'AAAAC3NzaC1lZDI1NTE5AAAAIGEDq2YwdpoRK1h056y8Ht/n9Ws4/heeS0NPElT0W3Rw';
const SHOP = '0191f0a0-0000-7000-8000-00000000b001';

/** Opens the app on the `deploy` scenario with shop's staging active, and a Server's Provision tab. */
async function openProvision(page: Page, serverId: string, settings: Partial<Settings> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'deploy', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.staging').click();
  await page.getByTestId('shell.switcher.deploy').click();
  await page.getByTestId(`deploy.sidebar.server.${serverId}`).click();
  await expect(page.getByTestId('deploy.server')).toBeVisible();
  await page.getByTestId('deploy.server.tabs.provision').click();
  await expect(page.getByTestId('deploy.provision.precondition.os')).toBeVisible();
}

// The title bar's environment picker belongs to the projects feature, which its own specs check.
const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page })
    .exclude('[data-testid="projects.environment.trigger"]')
    .analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('a server on an unsupported system says what failed and how to fix it', async ({ page }) => {
  await openProvision(page, OLD);
  const os = page.getByTestId('deploy.provision.precondition.os');
  await expect(os).toHaveAttribute('data-status', 'fail');
  await expect(os).toContainText('Ubuntu 22.04.4 LTS');
  await expect(os).toContainText('Provisioning needs Ubuntu 24.04 or 26.04 LTS.');
  await expect(page.getByTestId('deploy.provision.precondition.systemd')).toHaveAttribute(
    'data-status',
    'ok',
  );
  await expect(page.getByTestId('deploy.provision.plan')).toHaveCount(0);
  await page.getByTestId('deploy.provision.recheck').click();
  await expect(os).toHaveAttribute('data-status', 'fail');
});

test('a fresh server’s form starts from the suggestion', async ({ page }) => {
  await openProvision(page, FRESH);
  await expect(page.getByTestId('deploy.provision.profile.deployUser')).toHaveValue('deploy');
  await expect(page.getByTestId('deploy.provision.profile.php.8.4')).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('deploy.provision.profile.cliDefault')).toHaveValue('8.4');
  await expect(page.getByTestId('deploy.provision.profile.node')).toHaveValue('nodesource-24');
  await expect(page.getByTestId('deploy.provision.profile.swapMiB')).toHaveValue('2048');
  await expect(page.getByTestId('deploy.provision.profile.timezone')).toHaveValue('UTC');
  await expect(page.getByTestId('deploy.provision.key.0')).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('deploy.provision.key.0.row')).toContainText('you@this-laptop');
  await expect(page.getByTestId('deploy.provision.key.1')).toBeDisabled();
  await expect(page.getByTestId('deploy.provision.key.1.row')).toContainText('Not offered');
});

test('a pasted key with options is refused before Plan', async ({ page }) => {
  await openProvision(page, FRESH);
  await page.getByTestId('deploy.provision.key.paste').fill(`from="10.0.0.1" ssh-ed25519 ${CI_KEY} ci`);
  await page.getByTestId('deploy.provision.plan').click();
  await expect(page.getByTestId('deploy.provision.key.error')).toContainText('options');
  await expect(page.getByTestId('deploy.provision.key.2')).toHaveCount(0);
  await expect(page.getByTestId('deploy.provision.planView')).toHaveCount(0);
  // Without its options, it is a key like any other.
  await page.getByTestId('deploy.provision.key.paste').fill(`ssh-ed25519 ${CI_KEY} teammate@desk`);
  await page.getByTestId('deploy.provision.key.add').click();
  await expect(page.getByTestId('deploy.provision.key.2')).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('deploy.provision.key.error')).toHaveCount(0);
});

test('a server set up by hand plans with modules in place, warnings and the rung', async ({ page }) => {
  await openProvision(page, HALF);
  await page.getByTestId('deploy.provision.plan').click();
  await expect(page.getByTestId('deploy.provision.planView')).toBeVisible();
  await expect(page.getByTestId('deploy.provision.module.nginx')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('deploy.provision.module.nginx')).toContainText('nginx installed');
  await expect(page.getByTestId('deploy.provision.module.fail2ban')).toHaveAttribute('data-state', 'off');
  await expect(page.getByTestId('deploy.provision.module.ssh')).toHaveAttribute('data-state', 'apply');
  await expect(page.getByTestId('deploy.provision.warning.deployUserSudo')).toBeVisible();
  await expect(page.getByTestId('deploy.provision.warning.passwordLoginOff')).toBeVisible();
  await expect(page.getByTestId('deploy.provision.rung')).toHaveText(
    'Changes here: type to confirm (default)',
  );
  await page.getByTestId('deploy.provision.discard').click();
  await expect(page.getByTestId('deploy.provision.profile.deployUser')).toBeVisible();
});

test('a module’s change set expands with its diff as text', async ({ page }) => {
  await openProvision(page, HALF);
  await page.getByTestId('deploy.provision.plan').click();
  await page.getByTestId('deploy.provision.module.unattendedUpgrades.toggle').click();
  const changeSet = page.getByTestId('deploy.provision.module.unattendedUpgrades.0');
  await expect(changeSet).toContainText('Unattended upgrades');
  await expect(changeSet.getByTestId('deploy.changes.warning.foreignFile')).toBeVisible();
  await changeSet.locator('button', { hasText: '/etc/apt/apt.conf.d/' }).click();
  const diff = page.getByTestId('deploy.changes.diff');
  await expect(diff).toContainText('-APT::Periodic::Unattended-Upgrade "0";');
  await expect(diff.locator('script, b, a')).toHaveCount(0);
});

test('works from the keyboard alone', async ({ page }) => {
  await openProvision(page, HALF);
  await page.getByTestId('deploy.provision.plan').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('deploy.provision.planView')).toBeVisible();
  await page.getByTestId('deploy.provision.module.unattendedUpgrades.toggle').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('deploy.provision.module.unattendedUpgrades.0')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('deploy.provision.module.unattendedUpgrades.0')).toHaveCount(0);
  await page.getByTestId('deploy.provision.discard').focus();
  await page.keyboard.press('Enter');
  // Back at the form, the keys are a checklist: Space picks one.
  await page.getByTestId('deploy.provision.key.0').focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('deploy.provision.key.0')).toHaveAttribute('data-state', 'unchecked');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('deploy.provision.key.0')).toHaveAttribute('data-state', 'checked');
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  for (const shape of ['crisp', 'soft'] as const) {
    test(`axe and screenshots (${theme}, ${shape})`, async ({ page }, testInfo) => {
      test.slow();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
      const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
      const settings = { 'appearance.theme': kind, [pick]: theme, 'appearance.shape': shape } as const;
      await openProvision(page, OLD, settings);
      expect(await serious(page)).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`deploy-provision-refused-${theme}-${shape}.png`) });
      await page.getByTestId(`deploy.sidebar.server.${HALF}`).click();
      await page.getByTestId('deploy.server.tabs.provision').click();
      await expect(page.getByTestId('deploy.provision.profile.deployUser')).toBeVisible();
      expect(await serious(page)).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`deploy-provision-form-${theme}-${shape}.png`) });
      await page.getByTestId('deploy.provision.plan').click();
      await page.getByTestId('deploy.provision.module.unattendedUpgrades.toggle').click();
      await page
        .getByTestId('deploy.provision.module.unattendedUpgrades.0')
        .locator('button', { hasText: '/etc/apt/apt.conf.d/' })
        .click();
      await expect(page.getByTestId('deploy.changes.diff')).toBeVisible();
      expect(await serious(page)).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`deploy-provision-plan-${theme}-${shape}.png`) });
    });
  }
}
