import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';

import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import { DeployServer, releasesSection, seedDeployProject } from '../seed/deploy';
import { stubMessageBoxes } from './helpers';

// Deploy Phase 4 plan PR 11 (§3.6; DEPLOY-43, Q11, Q12), against the test environment's php-app container over SSH: set
// up push-to-deploy for staging from the CI tab. The plan shows the new key's fingerprint and the CI secret's name;
// "Install key on <server> and copy it" applies it after the rung's confirmation, and main puts the private key on its
// clipboard, which the window never shows. Write workflow file writes the workflow into the Project folder only on the
// press, with {brand}'s header and the Server pinned. Main's "Run a program?" box, which lists the recipe, is answered
// Run.

const test = base.extend<{ server: DeployServer }>({
  server: async ({ app }, use) => {
    await stubMessageBoxes(app, { response: 0 });
    const server = await DeployServer.connect();
    try {
      await use(server);
    } finally {
      await server.dispose();
    }
  },
});

test.use({ requires: ['php-app'] });

test(
  'sets up push-to-deploy: the key goes only to main’s clipboard, and the workflow only on the press',
  { tag: ['@DEPLOY-43'] },
  async ({ page, core, pick, server, mainHook }) => {
    test.setTimeout(240_000);
    const project = await seedDeployProject(core, pick, { deploy: releasesSection(server, { build: [] }) });
    await reloadApp(page);
    const { deploy } = pagesFor(page);
    await deploy.show(project.projectId);
    await deploy.openTarget('staging');
    await deploy.allowRecipe();
    await deploy.tab('ci');
    await expect(page.getByTestId('deploy.ci.state')).toHaveText('Not set up');
    await expect(page.getByTestId('deploy.ci.gate')).toContainText('migration preview');

    await page.getByTestId('deploy.ci.install').click();
    await expect(page.getByTestId('deploy.ci.plan')).toBeVisible({ timeout: 60_000 });
    const fingerprint = (await page.getByTestId('deploy.ci.plan.fingerprint').textContent()) ?? '';
    expect(fingerprint).toMatch(/^SHA256:/);
    const variable = `${brand.executableName.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_DEPLOY_KEY`;
    await expect(page.getByTestId('deploy.ci.plan.variable')).toHaveText(variable);

    await page.getByTestId('deploy.ci.plan.apply').click();
    await deploy.confirm();
    await expect(page.getByTestId('deploy.ci.result')).toContainText(fingerprint, { timeout: 60_000 });
    await expect.poll(() => mainHook('clipboardText')).toContain('-----BEGIN OPENSSH PRIVATE KEY-----');
    await expect(page.locator('body')).not.toContainText('PRIVATE KEY');
    await expect(page.getByTestId('deploy.ci.state')).toHaveText('Set up');
    await expect(page.getByTestId('deploy.ci.fingerprint')).toHaveText(fingerprint);

    // Nothing in the Project folder until Write workflow file.
    const relative = (await page.getByTestId('deploy.ci.workflow.path').textContent()) ?? '';
    const file = path.join(project.root, relative);
    expect(existsSync(file)).toBe(false);
    await page.getByTestId('deploy.ci.workflow.write').click();
    await expect(page.getByTestId('deploy.ci.workflow.state')).toHaveText('Up to date');
    const text = readFileSync(file, 'utf8');
    expect(text.split('\n')[0]).toContain(brand.name);
    expect(text).toContain('StrictHostKeyChecking=yes');
    expect(text).toContain(`secrets.${variable}`);
    expect(text).not.toContain('PRIVATE KEY');
  },
);
