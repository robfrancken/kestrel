import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';

import { expect, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import { pagesFor } from '../pages';
import { closeApp, launchWith, pathPicker, userFolder } from './helpers';

// Suite principles §5.2 (F4): the app's links, against the real core. A link passed on the command line (as the OS
// does) shows the confirmation sheet; only Open runs it, and its Project resolves by the project file's name. A link to
// a command off the allowlist is refused. (A link that opens a pre-filled query tab comes with the query lens WP, which
// builds the receiving database.* command.)

const scheme = brand.executableName;

/** A folder whose project file names the Project `shop`, with a production environment. */
function shopFolder(): string {
  const root = path.join(userFolder(), 'shop');
  mkdirSync(path.join(root, `.${scheme}`), { recursive: true });
  writeFileSync(
    path.join(root, `.${scheme}`, 'project.json'),
    JSON.stringify({
      version: 1,
      name: 'shop',
      environments: [{ key: 'production', name: 'Production', tag: 'production' }],
    }),
  );
  return root;
}

test('a link opens the Project timeline only after the confirmation sheet', async ({ dataDir }) => {
  const appDir = path.join(dataDir, 'app');
  const root = shopFolder();
  // First run: the Project (named locally "My shop"; links name it by its file), and labs.projects on.
  const first = await launchWith(appDir);
  try {
    const core = reconnectingCoreClient(first.page);
    await pathPicker(first.app, first.page)('project', [root]);
    await core.projects.create({ rootPath: root, name: 'My shop' });
    await core.settings.set({ key: 'labs.projects', value: true });
    core.close();
  } finally {
    await closeApp(first.app);
  }

  const { app, page } = await launchWith(appDir, {
    args: [`${scheme}://shell/openTimeline?project=shop&env=production`],
    welcome: false,
  });
  try {
    const { links, timeline } = pagesFor(page);
    await expect(links.root).toBeVisible();
    await expect(links.message).toContainText('My shop · Production');
    await expect(timeline.root).toHaveCount(0);
    await links.open();
    await expect(timeline.root).toBeVisible();
    await expect(timeline.environmentFilter).toHaveAttribute('data-value', 'production');
  } finally {
    await closeApp(app);
  }
});

test('a link to a command off the allowlist is refused and runs nothing', async ({ dataDir }) => {
  const { app, page } = await launchWith(path.join(dataDir, 'refused'), {
    args: [`${scheme}://connections/delete`],
    welcome: false,
  });
  try {
    const { links } = pagesFor(page);
    await expect(links.message).toContainText('allowlist');
    await expect(links.openButton).toHaveCount(0);
    await links.close();
  } finally {
    await closeApp(app);
  }
});
