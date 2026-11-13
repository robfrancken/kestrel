import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CoreEvents, PromptRequest } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { userFolder } from './helpers';

// Capture and snapshot design §8.4 (WP 13.20e, SITES-20): the request inspector against the real core. A plain PHP
// site started and opened through the router is recorded: its request shows in the Requests tab with its status, the
// app side isn't offered (not Laravel), and Delete all requests… (after its confirm) empties the list. §18's e2e row
// adds: a Laravel branch site (the code runner's Laravel fixture, as a git repository with a branch) recording its app
// side, whose request shows its query and the file and line it came from; Explain on that query opening it in
// {applet.database} (pending: the inspector has no Explain action yet); and a share without Record visitors recording nothing its visitors do. Needs a
// real PHP (`php-local`) and the router listening; the core's capture.* (WP 13.20d); the Laravel case needs git and
// the fixture's vendor/ (composer install in packages/core/test/code/fixtures/laravel), the share case a private IPv4
// address. Written by the capture docs and e2e package; run by the daily dev run only.

test.use({ requires: ['php-local'] });

function plainSite(name: string): string {
  const root = path.join(userFolder(), name);
  mkdirSync(path.join(root, 'public'), { recursive: true });
  writeFileSync(path.join(root, 'composer.json'), `${JSON.stringify({ require: { php: '>=8.1' } })}\n`);
  writeFileSync(path.join(root, 'public', 'index.php'), `<?php echo 'hello from ${name}';\n`);
  return root;
}

async function activateProject(page: Page, projectId: string): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  const item = page.getByTestId(`projects.picker.project.${projectId}`);
  const name = (await item.innerText()).trim();
  await item.click();
  // A Local-only Project has no environment switcher, so the Project's name says the pick took.
  await expect(page.getByTestId('projects.switcher.name')).toHaveText(name);
}

async function runningSite(
  page: Page,
  core: CoreClient,
  pick: PickPaths,
): Promise<{ siteId: string; url: string }> {
  const root = plainSite('recorded-blog');
  await pick('project', [root]);
  const projectId = (await core.projects.create({ rootPath: root })).id;
  await reloadApp(page);
  await activateProject(page, projectId);
  const { sites } = pagesFor(page);
  await sites.show();
  await sites.addActiveProject('PHP', { start: true });
  await sites.expectState('Running');
  const [site] = await core.sites.list({ projectId });
  if (!site?.url) throw new Error('The site has no URL');
  return { siteId: site.id, url: site.url };
}

test(
  'a request through the router shows in the Requests tab, and Delete all requests empties it',
  { tag: ['@SITES-20'] },
  async ({ page, core, pick }) => {
    const { siteId, url } = await runningSite(page, core, pick);
    test.skip(url.includes('127.0.0.1'), 'The router isn’t listening here, so nothing is recorded.');

    expect(await (await fetch(url)).text()).toContain('hello from recorded-blog');
    await pagesFor(page).sites.tab('requests');
    const home = page.locator('[data-testid^="sites.requests.row."][data-path="/"]');
    await expect(home).toBeVisible({ timeout: 15_000 });
    await expect(home).toContainText('200');
    await expect(page.getByTestId('sites.requests.unsupported')).toBeVisible();
    await expect(page.getByTestId('sites.requests.recordApp')).toHaveCount(0);

    await page.getByTestId('sites.requests.clear').click();
    await page.getByTestId('shell.dialog.confirm').click();
    await expect(home).toHaveCount(0);
    expect((await core.capture.requests.list({ siteId })).items).toEqual([]);
  },
);

const LARAVEL_FIXTURE = path.resolve(__dirname, '../../packages/core/test/code/fixtures/laravel');

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', ...args], {
    cwd,
    stdio: 'pipe',
  })
    .toString()
    .trim();

/**
 * `<user folder>/<name>`: the Laravel fixture as a git repository, its /orders route running one query, with branch
 * feature-x and an untracked .env; vendor/ is copied in, never committed, so a branch's worktree clones it.
 */
function laravelRepository(name: string): string {
  const root = path.join(userFolder(), name);
  cpSync(LARAVEL_FIXTURE, root, {
    recursive: true,
    dereference: true,
    // What the loader's runs leave in the fixture stays there.
    filter: (source) => !/[\\/]bootstrap[\\/]cache[\\/].+\.php$/.test(source) && !source.endsWith('.sqlite'),
  });
  mkdirSync(path.join(root, 'public'), { recursive: true });
  mkdirSync(path.join(root, 'routes'), { recursive: true });
  writeFileSync(
    path.join(root, 'public', 'index.php'),
    "<?php\nrequire __DIR__.'/../vendor/autoload.php';\n(require_once __DIR__.'/../bootstrap/app.php')->handleRequest(Illuminate\\Http\\Request::capture());\n",
  );
  const routes = (page: string) =>
    [
      '<?php',
      'use Illuminate\\Support\\Facades\\DB;',
      'use Illuminate\\Support\\Facades\\Route;',
      `Route::get('/orders', function () { DB::select('select ? as one', [1]); return '${page}'; })->name('orders.index');`,
    ].join('\n');
  writeFileSync(path.join(root, 'routes', 'web.php'), routes('main'));
  const bootstrap = path.join(root, 'bootstrap', 'app.php');
  writeFileSync(
    bootstrap,
    readFileSync(bootstrap, 'utf8').replace(
      'return Application::configure(basePath: dirname(__DIR__))',
      "return Application::configure(basePath: dirname(__DIR__))\n    ->withRouting(web: __DIR__.'/../routes/web.php')",
    ),
  );
  writeFileSync(path.join(root, '.gitignore'), '.env\n/vendor/\n/database/*.sqlite\n');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'main');
  git(root, 'checkout', '-qb', 'feature-x');
  writeFileSync(path.join(root, 'routes', 'web.php'), routes('feature-x'));
  git(root, 'commit', '-qam', 'The feature');
  git(root, 'checkout', '-q', 'main');
  writeFileSync(
    path.join(root, '.env'),
    [
      'APP_NAME=shop',
      'APP_KEY=base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      'APP_URL=http://shop.test',
      'SESSION_DRIVER=array',
      'LOG_CHANNEL=single',
      'DB_CONNECTION=sqlite',
      '',
    ].join('\n'),
  );
  return root;
}

/** Confirms what the ladder asks this client, as a person would. */
function confirmPrompts(core: CoreClient): () => void {
  return core.on('prompt.request', (request: PromptRequest) => {
    if (request.kind === 'confirm')
      void core.prompts.respond({
        promptId: request.promptId,
        response: { kind: 'confirm', confirmed: true, typedText: request.typed?.expected ?? '' },
      });
  });
}

/** Applies a branch plan and resolves with the run's finished event. */
async function runBranch(core: CoreClient, planId: string): Promise<CoreEvents['sites.branches.finished']> {
  const finished = new Promise<CoreEvents['sites.branches.finished']>((resolve) => {
    const off = core.on('sites.branches.finished', (payload) => {
      off();
      resolve(payload);
    });
  });
  await core.sites.branches.apply({ planId });
  return finished;
}

/** A running Laravel branch site recording its app side, shown on its Requests tab; its URL through the router. */
async function recordingLaravelBranch(
  page: Page,
  core: CoreClient,
  pick: PickPaths,
): Promise<{ siteId: string; url: string; offPrompts: () => void }> {
  const root = laravelRepository('shop');
  await pick('project', [root]);
  const projectId = (await core.projects.create({ rootPath: root })).id;
  await core.sites.create({ rootPath: root, projectId });
  const offPrompts = confirmPrompts(core);
  const plan = await core.sites.branches.plan({ kind: 'create', projectId, branch: 'feature-x' });
  const done = await runBranch(core, plan.planId);
  expect(done.outcome).toBe('ok');
  const siteId = done.siteId;
  await reloadApp(page);
  await activateProject(page, projectId);
  const { sites } = pagesFor(page);
  await sites.show();
  await sites.open('feature-x');
  await sites.expectState('Running');
  const { url } = await core.sites.get({ siteId });
  test.skip(
    url === null || url.includes('127.0.0.1'),
    'The router isn’t listening here, so nothing is recorded.',
  );
  await sites.tab('requests');
  await sites.recordApp();
  await sites.expectState('Running');
  return { siteId, url: url!, offPrompts };
}

test(
  'a Laravel branch site’s request shows its query, and the file and line the query came from',
  { tag: ['@SITES-20'] },
  async ({ page, core, pick }) => {
    test.skip(
      !existsSync(path.join(LARAVEL_FIXTURE, 'vendor', 'autoload.php')),
      'Needs the Laravel fixture’s vendor/: run composer install in packages/core/test/code/fixtures/laravel.',
    );
    const { siteId, url, offPrompts } = await recordingLaravelBranch(page, core, pick);
    try {
      expect(await (await fetch(`${url}/orders`)).text()).toBe('feature-x');
      const { sites } = pagesFor(page);
      const orders = sites.request('/orders');
      await expect(orders).toBeVisible({ timeout: 15_000 });
      await expect(orders).toContainText('200');
      await orders.click();
      await expect(sites.requestTab('queries')).toContainText('1');
      await sites.requestTab('queries').click();
      await expect(sites.query(0)).toContainText('as one');
      await expect(sites.query(0, 'origin')).toContainText('routes/web.php');
    } finally {
      // A failed run mustn't leave the branch site serving on the machine.
      await core.sites.stop({ siteId }).catch(() => undefined);
      offPrompts();
    }
  },
);

test.fixme(
  'Explain on a captured query opens it in {applet.database}, ready to show its plan',
  { tag: ['@SITES-20'] },
  async ({ page, core, pick }) => {
    // Pending: the inspector's queries offer Copy SQL and their origin, but no Explain yet (capture and snapshot
    // design §7, database.openSqlWithPlan). Once they do, this is the Laravel case above, then Explain.
    const { siteId, url, offPrompts } = await recordingLaravelBranch(page, core, pick);
    try {
      await fetch(`${url}/orders`);
      const { sites } = pagesFor(page);
      await sites.request('/orders').click();
      await sites.requestTab('queries').click();
      await page.getByTestId('sites.requests.query.0.explain').click();
      await expect(page.getByTestId('shell.switcher.database')).toHaveAttribute('aria-current', 'page');
      await expect(page.getByTestId('query.handoff.banner')).toContainText('Nothing has run yet');
    } finally {
      await core.sites.stop({ siteId }).catch(() => undefined);
      offPrompts();
    }
  },
);

/** Skips the test where this machine has no private address to share on. */
async function needLanShare(core: CoreClient): Promise<void> {
  const tools = await core.sites.shares.tools({});
  test.skip(tools.addresses.length === 0, 'This machine has no private IPv4 address to share on.');
}

test(
  'a share without Record visitors records nothing its visitors do',
  { tag: ['@SITES-20'] },
  async ({ page, core, pick }) => {
    await needLanShare(core);
    const { siteId, url } = await runningSite(page, core, pick);
    test.skip(url.includes('127.0.0.1'), 'The router isn’t listening here, so nothing is recorded.');

    await pagesFor(page).sites.menu('share');
    await page.getByTestId('sites.share.kind.lan').click();
    await expect(page.getByTestId('sites.share.recordVisitors')).not.toBeChecked();
    await page.getByTestId('sites.share.start').click();
    await page.getByTestId('projects.confirm.run').click();
    const shown = page.getByTestId('sites.share.url');
    await expect(shown).toContainText('?share-key=', { timeout: 30_000 });
    await expect(page.getByTestId('sites.share.recording')).toHaveCount(0);
    const keyed = (await shown.textContent())!.trim();
    const visitor = new URL(keyed);
    visitor.pathname = '/from-a-visitor';

    // A visitor's request through the share, then the developer's own through the router, which is recorded.
    expect((await fetch(visitor)).status).toBeLessThan(500);
    expect(await (await fetch(url)).text()).toContain('hello from recorded-blog');
    await page.getByTestId('sites.share.stop').click();
    await expect
      .poll(async () => (await core.capture.requests.list({ siteId })).items.length, { timeout: 15_000 })
      .toBeGreaterThan(0);
    const { items } = await core.capture.requests.list({ siteId });
    expect(items.filter((item) => item.via === 'share')).toEqual([]);
    expect(items.filter((item) => item.path === '/from-a-visitor')).toEqual([]);
  },
);
