import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { recordedMessageBoxes, stubMessageBoxes, userFolder } from './helpers';

// Local sites design §10.1 and §12 "e2e" (WP 13.12b, SITES-11): a Project on a plain PHP folder without a project file
// → the Recipe tab starts from the suggestion → a worker process is added and Write project file writes the project
// file (after the renderer's own confirmation) → Start asks main's "Run a program?" box once, with the command lines,
// and the worker runs → a change to the file on disk (as a pull would bring) shows in the tab, and the next Start asks
// again. Then a process of the user's own, added in Settings, goes through the same box. Main's box is stubbed and
// answered Run. Needs a real PHP (`php-local`) and the core's recipe (WP 13.8). Run by the daily dev run only.

test.use({ requires: ['php-local'] });

const PROJECT_FILE = path.join(`.${brand.executableName}`, 'project.json');
/** A long-running process that prints a line a second: a queue worker's stand-in. */
const WORKER = `{php} -r 'while (true) { echo "tick", PHP_EOL; sleep(1); }'`;

/** A plain PHP site (composer.json, public/index.php) in the test's user folder. */
function plainSite(name: string): string {
  const root = path.join(userFolder(), name);
  mkdirSync(path.join(root, 'public'), { recursive: true });
  writeFileSync(path.join(root, 'composer.json'), `${JSON.stringify({ require: { php: '>=8.1' } })}\n`);
  writeFileSync(path.join(root, 'public', 'index.php'), `<?php echo 'hello from ${name}';\n`);
  return root;
}

/** Skips the test while the core doesn't serve sites.recipe.* yet (WP 13.8 answers it; before it, UNSUPPORTED). */
async function needRecipeCore(core: CoreClient, siteId: string): Promise<void> {
  const served = await core.sites.recipe.get({ siteId }).then(
    () => true,
    (error: unknown) => (error as { code?: unknown } | null)?.code !== 'UNSUPPORTED',
  );
  test.skip(!served, 'The core answers UNSUPPORTED for sites.recipe.*: it needs WP 13.8.');
}

async function seedProject(core: CoreClient, pick: PickPaths, root: string): Promise<string> {
  await pick('project', [root]);
  return (await core.projects.create({ rootPath: root })).id;
}

async function activateProject(page: Page, projectId: string): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  const item = page.getByTestId(`projects.picker.project.${projectId}`);
  const name = (await item.innerText()).trim();
  await item.click();
  // A Local-only Project has no environment switcher, so the Project's name says the pick took.
  await expect(page.getByTestId('projects.switcher.name')).toHaveText(name);
}

const sitesSection = (root: string): { processes?: Record<string, { run: string[] } | null> } =>
  (JSON.parse(readFileSync(path.join(root, PROJECT_FILE), 'utf8')) as { sites?: object }).sites ?? {};

test(
  'a recipe saved to the repository runs only after main’s box allows it, and asks again when the file changes',
  { tag: ['@SITES-11'] },
  async ({ page, core, pick, app }) => {
    test.setTimeout(180_000);
    await stubMessageBoxes(app, { response: 0 });
    const root = plainSite('shop');
    const projectId = await seedProject(core, pick, root);
    await reloadApp(page);
    await activateProject(page, projectId);
    const { sites } = pagesFor(page);
    await sites.show();
    await sites.addActiveProject('PHP');
    const [site] = await core.sites.list({ projectId });
    if (!site) throw new Error('The site is missing');
    await needRecipeCore(core, site.id);
    try {
      // No section yet: the form starts from the suggestion, and nothing is written until Save.
      await sites.tab('recipe');
      await expect(page.getByTestId('sites.recipe.state')).toContainText('No recipe yet');
      await expect(page.getByTestId('sites.recipe.suggestion.source.detected')).toBeVisible();
      await sites.addProcess('recipe', 'worker', WORKER);
      await page.getByTestId('sites.recipe.save').click();
      // The Project has no project file yet: the renderer asks before writing one.
      await page.getByTestId('shell.dialog.confirm').click();
      // Saved: the recipe reads from the file, which the blue strip says; the "No recipe yet" line goes.
      await expect(page.getByTestId('sites.recipe.state')).toHaveCount(0);
      expect(sitesSection(root).processes?.['worker']?.run[0]).toBe('{php}');
      await expect(page.getByTestId('sites.recipe.approval')).toContainText('worker: ');

      // Start asks once, with the command lines, then the worker runs.
      await sites.start.click();
      await sites.expectState('Running');
      let boxes = await recordedMessageBoxes(app);
      expect(boxes).toHaveLength(1);
      expect(boxes[0]?.detail).toContain('worker');
      await sites.tab('overview');
      await expect(sites.process('worker', 'state')).toHaveText('Running', { timeout: 30_000 });
      await expect(sites.process('worker', 'origin')).toHaveText('Recipe');
      await sites.stop.click();
      await sites.expectState('Stopped');

      // A pull changes the worker's command: the tab shows it, and the next start asks again.
      const file = JSON.parse(readFileSync(path.join(root, PROJECT_FILE), 'utf8')) as {
        sites: { processes: Record<string, { run: string[] }> };
      };
      file.sites.processes['worker'] = { run: ['{php}', '-r', 'while (true) { sleep(1); }'] };
      writeFileSync(path.join(root, PROJECT_FILE), `${JSON.stringify(file, null, 2)}\n`);
      await sites.tab('recipe');
      await expect(page.getByTestId('sites.recipe.process.worker.run')).toHaveValue(
        `{php} -r 'while (true) { sleep(1); }'`,
        { timeout: 30_000 },
      );
      await expect(page.getByTestId('sites.recipe.approval')).toContainText('asks before it runs');
      await sites.start.click();
      await sites.expectState('Running');
      boxes = await recordedMessageBoxes(app);
      expect(boxes).toHaveLength(2);
    } finally {
      await core.sites.stop({ siteId: site.id }).catch(() => undefined);
    }
  },
);

test(
  'a process of the user’s own, added in Settings, goes through the same box',
  { tag: ['@SITES-11'] },
  async ({ page, core, pick, app }) => {
    test.setTimeout(180_000);
    await stubMessageBoxes(app, { response: 0 });
    const root = plainSite('blog');
    const projectId = await seedProject(core, pick, root);
    await reloadApp(page);
    await activateProject(page, projectId);
    const { sites } = pagesFor(page);
    await sites.show();
    await sites.addActiveProject('PHP');
    const [site] = await core.sites.list({ projectId });
    if (!site) throw new Error('The site is missing');
    await needRecipeCore(core, site.id);
    try {
      await sites.tab('settings');
      await sites.addProcess('settings', 'ticker', WORKER);
      await expect(page.getByTestId('sites.settings.process.ticker.run')).toHaveValue(WORKER);
      await sites.tab('overview');
      await expect(sites.process('ticker', 'origin')).toHaveText('Yours');
      // Personal: nothing reaches the project file.
      expect(() => readFileSync(path.join(root, PROJECT_FILE), 'utf8')).toThrow();

      await sites.start.click();
      await sites.expectState('Running');
      const boxes = await recordedMessageBoxes(app);
      expect(boxes).toHaveLength(1);
      expect(boxes[0]?.detail).toContain('ticker');
      await expect(sites.process('ticker', 'state')).toHaveText('Running', { timeout: 30_000 });
    } finally {
      await core.sites.stop({ siteId: site.id }).catch(() => undefined);
    }
  },
);
