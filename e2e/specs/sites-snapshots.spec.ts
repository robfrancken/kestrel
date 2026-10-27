import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CoreEvents, PromptRequest } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { postgresConnection } from '../seed/connections';
import { querySql, runSql } from '../seed/fixtures';
import { userFolder } from './helpers';

// Capture and snapshot design §10.1 and §18 (WP 13.19d, SITES-19) against the real core and Postgres: a branch whose
// run copies the main database gets the main database's rows through the snapshot engine's clone (a plain PHP folder,
// so nothing migrates or seeds), a snapshot of the branch's own database shows in its Snapshots tab, and removing the
// branch drops its database. Reset to clean state from the seeded snapshot is still pending: it needs a Laravel branch
// site on Postgres or MySQL (a SQLite branch database has no connection, so it gets no seeded snapshot). Needs a real
// PHP (php-local), git, Postgres and its pg_dump and pg_restore. Run by the daily dev run only.

test.use({ requires: ['php-local', 'postgres'] });

/** `<user folder>/<name>`: a plain PHP repository with a branch feature-x and an untracked .env. */
function repository(name: string, env: string): string {
  const root = path.join(userFolder(), name);
  mkdirSync(path.join(root, 'public'), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=e2e@example.com', '-c', 'user.name=e2e', ...args], {
      cwd: root,
      stdio: 'pipe',
    });
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(root, '.gitignore'), '.env\n');
  writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'shop';\n");
  git('add', '.');
  git('commit', '-qm', 'main');
  git('branch', 'feature-x');
  writeFileSync(path.join(root, '.env'), env);
  return root;
}

/** The next payload of `event` on `core`. */
function next<E extends keyof CoreEvents>(core: CoreClient, event: E): Promise<CoreEvents[E]> {
  return new Promise((resolve) => {
    const off = core.on(event, (payload) => {
      off();
      resolve(payload as CoreEvents[E]);
    });
  });
}

test(
  'copies the main Postgres database into the branch’s through the snapshot engine, and lists its snapshots',
  { tag: ['@SITES-19'] },
  async ({ page, core, pick, databases }) => {
    const main = await databases.create('postgres');
    const tools = await core.transfer.tools({ connectionId: main.connection.id });
    const missing = ['pg_dump', 'pg_restore'].filter(
      (name) => !tools.some((tool) => tool.name === name && tool.path !== null),
    );
    test.skip(missing.length > 0, `${missing.join(' and ')} aren’t installed here.`);
    await runSql(core, main.connection.id, 'CREATE TABLE items (id integer PRIMARY KEY, name text)');
    await runSql(core, main.connection.id, "INSERT INTO items VALUES (1, 'a'), (2, 'b')");
    const { host, port } = main.connection;
    const root = repository(
      'shop-pg',
      `APP_NAME=shop\nDB_CONNECTION=pgsql\nDB_HOST=${host}\nDB_PORT=${port}\nDB_DATABASE=${main.name}\n`,
    );
    await pick('project', [root]);
    const projectId = (await core.projects.create({ rootPath: root })).id;
    await core.sites.create({ rootPath: root, projectId });
    await core.projects.link({
      projectId,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: main.connection.id,
    });
    const offPrompts = core.on('prompt.request', (request: PromptRequest) => {
      if (request.kind === 'confirm')
        void core.prompts.respond({
          promptId: request.promptId,
          response: { kind: 'confirm', confirmed: true, typedText: request.typed?.expected ?? '' },
        });
    });
    let siteId: string | null = null;
    try {
      const plan = await core.sites.branches.plan({
        kind: 'create',
        projectId,
        branch: 'feature-x',
        database: 'copy',
      });
      expect(plan.steps.map((step) => step.id)).toContain('copyDatabase');
      const branchDatabase = plan.database!.name;
      const finished = next(core, 'sites.branches.finished');
      await core.sites.branches.apply({ planId: plan.planId });
      const done = await finished;
      expect(done.outcome).toBe('ok');
      siteId = done.siteId;
      const copy = await postgresConnection(core, branchDatabase, `${branchDatabase} (e2e)`);
      expect(await querySql(core, copy.id, 'SELECT count(*) FROM items')).toEqual([['2']]);
      await core.connections.delete({ id: copy.id });

      // A snapshot of the branch's own database shows in its Snapshots tab.
      const taken = await core.snapshots.plan({
        action: 'create',
        connectionId: main.connection.id,
        database: branchDatabase,
        label: 'Before the e2e',
      });
      const created = next(core, 'snapshots.changed');
      await core.snapshots.apply({
        planId: taken.planId,
        ...(taken.confirmation ? { confirmationToken: taken.confirmation.token } : {}),
      });
      const { snapshotId } = await created;
      await reloadApp(page);
      await page.getByTestId('projects.picker.trigger').click();
      await page.getByTestId(`projects.picker.project.${projectId}`).click();
      const { sites } = pagesFor(page);
      await sites.show();
      await sites.open('feature-x');
      await page.getByTestId('sites.tabs.snapshots').click();
      await expect(page.getByTestId(`sites.snapshots.${snapshotId}`)).toContainText('Before the e2e');

      const removal = await core.snapshots.plan({ action: 'remove', snapshotId });
      const removed = next(core, 'snapshots.changed');
      await core.snapshots.apply({
        planId: removal.planId,
        ...(removal.confirmation ? { confirmationToken: removal.confirmation.token } : {}),
      });
      await removed;
      const remove = await core.sites.branches.plan({ kind: 'remove', siteId });
      const gone = next(core, 'sites.branches.finished');
      await core.sites.branches.apply({ planId: remove.planId });
      expect((await gone).outcome).toBe('ok');
      siteId = null;
    } finally {
      // A failed run mustn't leave the branch site serving on the machine.
      if (siteId !== null) await core.sites.stop({ siteId }).catch(() => undefined);
      offPrompts();
    }
  },
);

test.fixme(
  'Reset to clean state restores the seeded snapshot of a branch site whose migrations haven’t changed',
  { tag: ['@SITES-19'] },
  async ({ page, core }) => {
    // Pending a Laravel branch site on Postgres (as sites-requests.spec.ts makes one on SQLite, with DB_CONNECTION=pgsql
    // and the connection linked to the Project's local environment): its migrate and seed take a `seeded` snapshot; a
    // row written behind the site's back; Reset to clean state from the branch line; the row gone, the seeded rows
    // back, and no migrate or seed step in the reset's progress.
    const { sites } = pagesFor(page);
    await sites.show();
    const [snapshot] = await core.snapshots.list({});
    expect(snapshot?.origin).toBe('seeded');
    await page.getByTestId('sites.branch.line.reset').click();
    await expect(sites.planStep('restoreSeeded')).toBeVisible({ timeout: 30_000 });
    await sites.branchRun.click();
    await expect(sites.branchOutcome).toContainText('reset', { timeout: 60_000 });
  },
);
