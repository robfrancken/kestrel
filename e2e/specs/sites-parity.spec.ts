import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { ElectronApplication } from '@playwright/test';
import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';

import { expect, reloadApp, test } from '../fixtures/app';
import { userFolder } from './helpers';

// Local sites Phase 3 plan §3.5 (WP 13.21b, SITES-21): the parity view through the real core. A
// sites.compareEnvironment link opens it for a Project's environment, and nothing is read until Compare is pressed;
// with no server linked, it says so plainly, and no value is on screen. Run by the daily dev run only.

async function openLink(app: ElectronApplication, url: string): Promise<void> {
  await app.evaluate(({ app: electronApp }, link) => {
    electronApp.emit('open-url', { preventDefault: () => undefined }, link);
  }, url);
}

test(
  'a compareEnvironment link opens the view, which reads only on Compare and names a missing server plainly',
  { tag: ['@SITES-21'] },
  async ({ page, core, pick, app }) => {
    const root = path.join(userFolder(), 'compared-shop');
    mkdirSync(path.join(root, 'public'), { recursive: true });
    writeFileSync(path.join(root, '.env'), 'APP_KEY=base64:never-on-screen-DISTINCT\nAPP_NAME=shop\n');
    writeFileSync(path.join(root, 'public', 'index.php'), '<?php echo "ok";\n');
    await pick('project', [root]);
    const project = await core.projects.create({ rootPath: root });
    await core.sites.create({ rootPath: root, projectId: project.id });
    await reloadApp(page);

    await openLink(
      app,
      formatDeepLink(
        { commandId: 'sites.compareEnvironment', project: project.name, env: 'local', payload: {} },
        brand.executableName,
      ),
    );
    await page.getByTestId('handoffs.sheet.open').click();
    const view = page.getByTestId('sites.parity.view');
    await expect(view).toBeVisible();
    await expect(page.getByTestId('sites.parity.php')).toHaveCount(0);

    await page.getByTestId('sites.parity.refresh').click();
    await expect(page.getByTestId('sites.parity.problem')).toContainText('No server is linked');
    // With no server, no key was read there: the v2 compare (board OutCompare) lists such a key neither as a difference
    // nor as a match.
    await expect(page.locator('[data-testid^="sites.parity.env."]')).toHaveCount(0);
    await expect(view).not.toContainText('never-on-screen');
  },
);
