import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { ProjectEnvironment } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { expect, reloadApp, test } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { phpAppEndpoint } from '../requires';
import { sqliteConnection, sshKeyFile } from '../seed/connections';
import { openConnection, runSql } from '../seed/fixtures';
import { answerHostKeys, fingerprintSha256 } from '../seed/host-keys';
import { testEnv } from '../seed/test-env';
import { stubFileDialogs, userFolder } from './helpers';

// Run-code design §7 "e2e" (C4): a Project whose environments run on the test environment's php-app container over
// SSH (a local php may be a containerised wrapper that can't run the runner's scripts, so the e2e doesn't use one).
// Write and run code and see the model tree and its queries; a production run asks first and starts Read-only; a Dry
// run rolls back; a sleep(60) cancels; Save to the Project folder as a file writes the file into the Project folder. Query-lens design
// §1, §3.6 and §5.12 (C8a): the lens on an N+1 run, Read-only refusing a write, a Dry run and its Apply, a direct
// Write on production needing a dry run first, and the lint making the approval typed. Query-lens design §4.6 and §6.7
// (C8b): Explain on a posts query, the picker after unlinking, Open failing SQL, comparing two runs and saving one as
// Markdown, and the Project timeline listing a Dry run and its Apply, reached from Run log.

test.use({ requires: ['php-app'] });

const ENVIRONMENTS: ProjectEnvironment[] = [
  { key: 'local', name: 'Local', tag: 'local' },
  { key: 'production', name: 'Production', tag: 'production' },
];

/** The php-app container's host-key fingerprints, by `host:port`, for accepting its key once and saving it. */
async function phpAppFingerprints(): Promise<Map<string, string[]>> {
  const { testEnvHome } = await testEnv();
  const { host, port } = await phpAppEndpoint();
  const dir = path.join(testEnvHome(), 'hostkeys', 'php-app');
  const keys = readdirSync(dir)
    .filter((file) => file.endsWith('.pub'))
    .map((file) =>
      fingerprintSha256(readFileSync(path.join(dir, file), 'utf8').trim().split(/\s+/)[1] ?? ''),
    );
  return new Map([[`${host}:${port}`, keys]]);
}

/**
 * A Project folder whose local and production environments both run in php-app's fixture Laravel app, through a
 * saved Server linked to each, with its host key already trusted. The folder and the Server's key are picked, as the
 * user would (ROB-121).
 */
async function seedProject(core: CoreClient, pick: PickPaths): Promise<{ root: string; projectId: string }> {
  const { host, port, appPath } = await phpAppEndpoint();
  const root = path.join(userFolder(), 'shop');
  const projectFile = path.join(root, `.${brand.executableName}`, 'project.json');
  mkdirSync(path.dirname(projectFile), { recursive: true });
  writeFileSync(
    projectFile,
    `${JSON.stringify(
      {
        version: 1,
        name: 'shop',
        environments: ENVIRONMENTS,
        code: {
          environments: {
            local: { target: 'server', path: appPath },
            production: { target: 'server', path: appPath },
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  const keyPath = await sshKeyFile();
  await pick('key', [keyPath]);
  const server = await core.servers.create({
    draft: {
      name: 'php-app',
      host,
      port,
      user: (await testEnv()).testCredentials().sshUser,
      auth: 'key',
      keyPath,
      jumpHosts: [],
      environment: 'production',
      color: null,
      secretPolicy: 'ask',
    },
  });
  const answers = await answerHostKeys(core, {
    decision: 'acceptAndSave',
    expected: await phpAppFingerprints(),
  });
  try {
    const tested = await core.servers.test({ id: server.id });
    expect(tested.ok, JSON.stringify(tested)).toBe(true);
  } finally {
    answers.stop();
  }
  await pick('project', [root]);
  const project = await core.projects.create({ rootPath: root });
  for (const { key } of ENVIRONMENTS)
    await core.projects.link({
      projectId: project.id,
      environmentKey: key,
      applet: 'shared',
      kind: 'server',
      targetId: server.id,
    });
  return { root, projectId: project.id };
}

/** Puts Linus back as the fixture seeds him, should an Apply have deleted him (the image keeps its database). */
const RESTORE_LINUS =
  "if (! User::where('email', 'linus@example.test')->exists()) User::forceCreate(['id' => 3, 'name' => 'Linus', " +
  "'email' => 'linus@example.test', 'status' => 'banned']); return User::count();";

/**
 * Restores Linus through the core, not the UI, so a test that failed with a dialog open can't leave php-app's database
 * short a user for the next run. A Write in the local environment asks nothing.
 */
async function restoreLinus(core: CoreClient, projectId: string): Promise<void> {
  const outcomes = new Map<string, string>();
  const results = new Map<string, unknown>();
  const offs = [
    core.on('code.run.finished', ({ runId, outcome }) => outcomes.set(runId, outcome)),
    core.on('code.run.event', ({ runId, event }) => {
      if (event.type === 'result') results.set(runId, event.node);
    }),
  ];
  try {
    const { runId } = await core.code.run({
      code: RESTORE_LINUS,
      projectId,
      environmentKey: 'local',
      level: 'write',
    });
    await expect.poll(() => outcomes.get(runId), { timeout: 60_000 }).toBe('ok');
    expect(results.get(runId)).toEqual({ type: 'int', value: '3' });
  } finally {
    for (const off of offs) off();
  }
}

/** Each test's Project, seeded with php-app's users as the fixture has them. */
let project: { root: string; projectId: string };
test.beforeEach(async ({ core, pick }) => {
  project = await seedProject(core, pick);
  await restoreLinus(core, project.projectId);
});

test('runs code on a Project environment, asks and dry-runs in production, cancels, and shares a scratchpad', async ({
  page,
  core,
}) => {
  test.setTimeout(240_000);
  const { root, projectId } = project;
  await reloadApp(page);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${projectId}`).click();
  await expect(page.getByTestId('projects.environment.trigger')).toHaveAccessibleName(
    'Environment: Local (Local)',
  );

  const { code } = pagesFor(page);
  await code.show();
  await code.newScratchpad();
  await expect(code.target).toContainText('Local');

  // A model and the queries Laravel ran.
  await code.type('User::latest()->first()');
  await code.runWithKeys();
  await code.finished('ok');
  await expect(code.result).toContainText('App\\Models\\User #');
  await expect(code.outputTab('queries')).toHaveText(/^Queries [1-9]/);
  await code.outputTab('queries').click();
  await expect(page.getByTestId('code.queries.0.sql')).toContainText('users');

  // Production asks first and starts Read-only; a Dry run rolls back.
  await code.runIn('production');
  await expect(code.level).toHaveAttribute('data-value', 'readOnly');
  await code.setLevel('dryRun');
  await code.type('User::query()->delete(); return User::count();');
  await code.run.click();
  await expect(page.getByTestId('projects.confirm')).toBeVisible();
  await expect(page.getByTestId('projects.confirm.environment')).toContainText('Production');
  await page.getByTestId('projects.confirm.run').click();
  await code.finished('ok');
  await expect(code.result).toHaveText('0');
  await expect(page.getByTestId('code.status.rolledBack')).toBeVisible();

  // Nothing was deleted.
  await code.runIn('local');
  await expect(code.level).toHaveAttribute('data-value', 'write');
  await code.type('return User::count();');
  await code.runWithKeys();
  await code.finished('ok');
  await expect(code.result).toHaveText('3');

  // A long run cancels within 5 s.
  await code.type('sleep(60);');
  await code.runWithKeys();
  await expect(code.cancel).toBeEnabled();
  await code.cancel.click();
  await code.finished('cancelled', 5_000);

  // Save to the Project folder as a file writes the scratchpad into the Project folder, and it lists under Shared.
  await code.type('return User::count();');
  const scratchpads = await core.code.scratchpads.list({ projectId });
  const pad = scratchpads.personal.find((p) => p.projectId === projectId);
  expect(pad).toBeDefined();
  await page.getByTestId(`code.sidebar.item.${pad?.id ?? ''}.menu`).click();
  await page.getByTestId(`code.sidebar.item.${pad?.id ?? ''}.saveToRepository`).click();
  const file = path.join(root, `.${brand.executableName}`, 'code', 'scratchpad-1.php');
  await expect.poll(() => existsSync(file)).toBe(true);
  expect(readFileSync(file, 'utf8')).toMatch(/^<\?php\n/);
  expect(readFileSync(file, 'utf8')).toContain('return User::count();');
  await expect(code.sharedItem('scratchpad-1.php')).toBeVisible();
});

test('the query lens and graded safety on the fixture app', async ({ page, core }) => {
  test.setTimeout(300_000);
  const { projectId } = project;
  await reloadApp(page);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${projectId}`).click();
  await expect(page.getByTestId('projects.environment.trigger')).toHaveAccessibleName(
    'Environment: Local (Local)',
  );

  const { code } = pagesFor(page);
  await code.show();
  await code.newScratchpad();
  await expect(code.target).toContainText('Local');
  await expect(code.level).toHaveAttribute('data-value', 'write');

  // §1: the N+1 run's summary, its group row and the gutter marker on line 1.
  await code.type('User::all()->each(fn ($u) => $u->posts->count());');
  await code.runWithKeys();
  await code.finished('ok');
  await code.outputTab('queries').click();
  await expect(page.getByTestId('code.queries.summary')).toHaveText(
    /^4 queries · 2 duplicates \(N\+1 on posts\) · [\d.,]+ ms$/,
  );
  await expect(page.getByTestId('code.queries.group.0')).toContainText('N+1');
  await expect(page.getByTestId('code.editor.lens.1')).toHaveAttribute('data-warn', 'true');

  // Production starts Read-only, and the database refuses the write.
  await code.runIn('production');
  await expect(code.level).toHaveAttribute('data-value', 'readOnly');
  const remove = "User::where('email', 'linus@example.test')->delete();";
  await code.type(remove);
  await code.run.click();
  await page.getByTestId('projects.confirm.run').click();
  await code.finished('exception');
  await expect(page.getByTestId('code.hint.readOnlyBlocked')).toContainText('this run is read-only');

  try {
    // A Dry run lists the delete and rolls it back; its Apply commits it.
    await code.setLevel('dryRun');
    await code.run.click();
    await page.getByTestId('projects.confirm.run').click();
    await code.finished('ok');
    await expect(page.getByTestId('code.status.rolledBack')).toBeVisible();
    await code.outputTab('writes').click();
    await expect(page.getByTestId('code.writes.0.text')).toHaveText('would delete 1 row in users');
    await expect(page.getByTestId('code.apply')).toHaveText('Apply to Production…');
    await page.getByTestId('code.apply').click();
    await expect(page.getByTestId('projects.confirm')).toBeVisible();
    const typed = page.getByTestId('projects.confirm.typed');
    if (await typed.isVisible()) await typed.fill('production');
    await page.getByTestId('projects.confirm.run').click();
    await expect(page.getByTestId('code.status.applied')).toBeVisible({ timeout: 60_000 });
    await code.setLevel('readOnly');
    await code.type('return User::count();');
    await code.run.click();
    await page.getByTestId('projects.confirm.run').click();
    await code.finished('ok');
    await expect(code.result).toHaveText('2');

    // The Dry run and its Apply are in the Project timeline, which Past runs' Project timeline opens on the code
    // applet's entries (UI design pass v2, board ComHistory).
    const { events } = await core.timeline.list({ projectId, filter: { applet: 'code' } });
    const levels = events.map((event) => (event.data as { level?: string }).level);
    expect(levels).toEqual(expect.arrayContaining(['dryRun', 'apply']));
    await page.getByTestId('code.sidebar.runLog').click();
    await page.getByTestId('code.pastRuns.timeline').click();
    await expect(page.getByTestId('projects.timeline')).toBeVisible();
    await page.keyboard.press('Escape');
    await code.show();

    // A Write on production needs a dry run first: nothing starts.
    await code.setLevel('write');
    await code.type(remove);
    await code.run.click();
    await expect(page.getByTestId('code.refusal')).toContainText('needs a dry run first');
    await expect(page.getByTestId('projects.confirm')).toHaveCount(0);

    // The lint marks truncate() on line 1 and makes the approval typed, even Read-only; cancelling starts nothing.
    await code.setLevel('readOnly');
    await code.type('User::truncate();');
    await expect(page.locator('[data-testid="code.editor"] .cm-lintRange-error')).toHaveCount(1);
    await expect(page.getByTestId('code.toolbar.lint')).toHaveText('1');
    const before = await page.getByTestId('code.status').textContent();
    await code.run.click();
    await expect(page.getByTestId('projects.confirm.typed')).toBeVisible();
    await page.getByTestId('projects.confirm.cancel').click();
    await expect(page.getByTestId('projects.confirm')).toHaveCount(0);
    await expect(page.getByTestId('code.status')).toHaveText(before ?? '');
  } finally {
    await restoreLinus(core, projectId);
  }
});

/** A local SQLite copy of the fixture app's tables (the server's own file can't be explained from here). */
async function fixtureCopy(core: CoreClient, pick: PickPaths): Promise<string> {
  const connection = await sqliteConnection(core, pick, { name: 'shop copy' });
  await openConnection(core, connection.id);
  await runSql(
    core,
    connection.id,
    'create table users (id integer primary key, name text, email text, status text);' +
      'create table posts (id integer primary key, user_id integer not null, title text);' +
      'create index posts_user_id_index on posts (user_id);',
  );
  return connection.id;
}

test('explains a captured query, opens failing SQL, and compares and exports runs', async ({
  page,
  core,
  app,
  pick,
}) => {
  test.setTimeout(300_000);
  const { projectId } = project;
  const copy = await fixtureCopy(core, pick);
  const link = { projectId, environmentKey: 'local', applet: 'database', kind: 'connection', targetId: copy };
  await core.projects.link(link);
  await reloadApp(page);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${projectId}`).click();
  await expect(page.getByTestId('projects.environment.trigger')).toHaveAccessibleName(
    'Environment: Local (Local)',
  );

  const { code } = pagesFor(page);
  await code.show();
  await code.newScratchpad();
  const queryText = page.locator('[data-testid="query.editor"] .cm-content');

  // §4.6: Explain on a posts query of the N+1 run opens the database tab with = 1; Show plan shows the plan's steps
  // (WP 5.9's Plan sub-tab, planned only).
  await code.type('User::all()->each(fn ($u) => $u->posts->count());');
  await code.runWithKeys();
  await code.finished('ok');
  await code.outputTab('queries').click();
  await code.queryAction('group.0', 'explain');
  await expect(queryText).toContainText('"user_id" = 1 ');
  await expect(page.getByTestId('query.handoff.banner')).toContainText('Nothing has run yet');
  await page.getByTestId('query.handoff.showPlan').click();
  const { plan } = pagesFor(page);
  await plan.shown();
  await expect(plan.rows().first()).toBeVisible();
  await expect(plan.summary).toContainText('Estimated, without running it');

  // After unlinking, Explain shows the picker, which links the connection and opens the tab.
  await core.projects.unlink(link);
  await code.show();
  await code.outputTab('queries').click();
  await code.queryAction('group.0', 'explain');
  await expect(page.getByTestId('code.picker.reason')).toContainText('no database connection linked');
  await page.getByTestId(`code.picker.option.${copy}`).click();
  await expect(page.getByTestId('code.picker.link')).toHaveAttribute('data-state', 'checked');
  await page.getByTestId('code.picker.continue').click();
  await expect(queryText).toContainText('"user_id" = 1 ');
  const resolved = await core.projects.resolve({ projectId, environmentKey: 'local' });
  expect(resolved.links.map((l) => l.targetId)).toContain(copy);

  // §13 hand-off #2: the failing statement opens with its value filled in.
  await code.show();
  await code.type("DB::select('select * from missing_table where id = ?', [5]);");
  await code.runWithKeys();
  await code.finished('exception');
  await page.getByTestId('code.exception.openFailingSql').click();
  await expect(queryText).toHaveText('select * from missing_table where id = 5');

  // §6.7: two runs whose results differ, compared, show the changed value; Save as Markdown writes the file.
  await code.show();
  await code.type('return User::count();');
  await code.runWithKeys();
  await code.finished('ok');
  await code.type("return User::where('id', '<', 3)->count();");
  await code.runWithKeys();
  await code.finished('ok');
  await code.openHistory();
  const newest =
    (await code.historyRuns().first().getAttribute('data-testid'))?.replace('code.history.run.', '') ?? '';
  await code.historyAction(newest, 'compare');
  await expect(page.getByTestId('code.diff.result.root')).toHaveAttribute('data-kind', 'changed');
  await expect(page.getByTestId('code.diff.result.root')).toContainText(/3\s*→.*2/);
  await page.getByTestId('code.diff.close').click();
  const file = path.join(userFolder(), 'run.md');
  await stubFileDialogs(app, { save: file });
  await code.historyAction(newest, 'saveMarkdown');
  await expect.poll(() => existsSync(file)).toBe(true);
  const markdown = readFileSync(file, 'utf8');
  expect(markdown).toContain("```php\nreturn User::where('id', '<', 3)->count();\n```");
  expect(markdown).toMatch(/1 query · [\d.,]+ ms/);
  // The history is the core's: it's there for any window that asks.
  const scratchpads = await core.code.scratchpads.list({ projectId });
  const pad = scratchpads.personal.find((p) => p.projectId === projectId);
  const { runs } = await core.code.history.list({
    scratchpad: { source: 'personal', scratchpadId: pad?.id ?? '' },
  });
  expect(runs.map((run) => run.runId)).toContain(newest);
});
