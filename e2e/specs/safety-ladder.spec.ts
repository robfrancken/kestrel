import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { ConnectionDraft, ProjectEnvironment } from '@suite/contracts';

import { expect, reloadApp, test } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { draft, saveConnection, sqliteConnection } from '../seed/connections';
import { loadFixture, querySql } from '../seed/fixtures';
import { newQuery, openSaved, userFolder } from './helpers';

// Suite principles §4.3 (F3): a team floor in the committed project file tightens SQL in the Project environment a
// connection is linked to, never loosens it, and goes away with a valid file without it. Against the real core.

const ENVIRONMENTS: ProjectEnvironment[] = [{ key: 'production', name: 'Production', tag: 'production' }];

/** A SQLite connection with the fixture tables, safe mode as given; seeded with safe mode off first. */
async function sqliteWith(
  core: Parameters<typeof saveConnection>[0],
  pick: PickPaths,
  name: string,
  fields: Partial<ConnectionDraft>,
): Promise<string> {
  const seeded = await sqliteConnection(core, pick, { name });
  await loadFixture(core, seeded.id, 'sqlite');
  await core.connections.close({ id: seeded.id });
  await saveConnection(core, { ...draft('sqlite', { name, file: seeded.file }), ...fields, id: seeded.id });
  return seeded.id;
}

test('a team floor tightens SQL in a Project environment', async ({ page, core, pick }) => {
  const root = path.join(userFolder(), 'shop');
  const projectFile = path.join(root, `.${brand.executableName}`, 'project.json');
  mkdirSync(path.dirname(projectFile), { recursive: true });
  const writeFile = (safety?: unknown) =>
    writeFileSync(
      projectFile,
      `${JSON.stringify({ version: 1, name: 'shop', environments: ENVIRONMENTS, ...(safety ? { safety } : {}) }, null, 2)}\n`,
    );
  writeFile({ production: { write: 'typed' } });

  const id = await sqliteWith(core, pick, 'shop-prod', {
    environment: 'production',
    safeMode: 'confirmWrites',
  });
  await core.settings.set({ key: 'labs.projects', value: true });
  await pick('project', [root]);
  const project = await core.projects.create({ rootPath: root });
  await core.projects.link({
    projectId: project.id,
    environmentKey: 'production',
    applet: 'database',
    kind: 'connection',
    targetId: id,
  });
  await reloadApp(page);
  // The window's Project: the core watches its folder.
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${project.id}`).click();
  await expect(page.getByTestId('projects.picker.trigger')).toContainText('shop');

  // Settings → Protected environments shows the ladder and the team floor.
  const { settings, reviewSql } = pagesFor(page);
  await settings.open();
  await settings.section('protection');
  await expect(page.getByTestId('settings.protection.rung.production.write.preview')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  const floor = page.getByTestId('settings.protection.team.production.write');
  await expect(floor).toHaveAttribute('data-source', 'team');
  await expect(floor).toContainText('Type the name');
  await settings.close();

  // A plain UPDATE on a confirm-writes connection now demands the connection's name, and says why.
  await openSaved(page, 'shop-prod');
  const editor = await newQuery(page);
  const update = "UPDATE suite_customers SET name = 'Ada Floor' WHERE id = 1";
  await editor.type(update);
  await editor.runAll();
  await expect(reviewSql.root).toBeVisible();
  await expect(page.getByTestId('safety.confirm.teamFloor')).toContainText('shop');
  await expect(reviewSql.typedName()).toBeVisible();
  await expect(reviewSql.confirmButton()).toBeDisabled();
  await reviewSql.cancel();
  expect(await querySql(core, id, "SELECT count(*) FROM suite_customers WHERE name = 'Ada Floor'")).toEqual([
    [0],
  ]);

  // Removing the floor takes a valid file without it; then the safe mode alone decides: confirm, no typing.
  writeFile();
  await expect
    .poll(
      async () =>
        (await core.safety.effectivePolicy({ projectId: project.id, environmentKey: 'production' })).team,
    )
    .toBeNull();
  await editor.runAll();
  await expect(reviewSql.root).toBeVisible();
  await expect(page.getByTestId('safety.confirm.teamFloor')).toHaveCount(0);
  await expect(reviewSql.typedName()).toHaveCount(0);
  await reviewSql.confirm();
  await expect
    .poll(() => querySql(core, id, "SELECT count(*) FROM suite_customers WHERE name = 'Ada Floor'"))
    .toEqual([[1]]);
});
