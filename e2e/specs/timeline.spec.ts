import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { StructureOperation, TimelineEvent } from '@suite/contracts';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { loadFixture, openConnection } from '../seed/fixtures';
import { stubFileDialogs, userFolder } from './helpers';

// Suite principles §6 (F4): the local Project timeline, against the real core. A structure change on a connection linked
// to a protected environment is recorded; the Timeline tab lists it and exports it as JSON.

test('a protected structure change is on the Project timeline, which exports as JSON', async ({
  app,
  page,
  core,
  pick,
}) => {
  const root = path.join(userFolder(), 'shop');
  mkdirSync(path.join(root, `.${brand.executableName}`), { recursive: true });
  writeFileSync(
    path.join(root, `.${brand.executableName}`, 'project.json'),
    JSON.stringify({
      version: 1,
      name: 'shop',
      environments: [{ key: 'production', name: 'Production', tag: 'production' }],
    }),
  );
  const connection = await sqliteConnection(core, pick, { name: 'shop-prod' });
  await openConnection(core, connection.id);
  await loadFixture(core, connection.id, 'sqlite');
  await pick('project', [root]);
  const project = await core.projects.create({ rootPath: root });
  await core.projects.link({
    projectId: project.id,
    environmentKey: 'production',
    applet: 'database',
    kind: 'connection',
    targetId: connection.id,
  });
  const op: StructureOperation = {
    kind: 'renameObject',
    ref: { connectionId: connection.id, database: null, schema: null, name: 'suite_orders', kind: 'table' },
    newName: 'suite_orders_archive',
  };
  let applied = await core.structure.apply({ connectionId: connection.id, database: null, op });
  if (applied.status === 'needsConfirmation')
    applied = await core.structure.apply({
      connectionId: connection.id,
      database: null,
      op,
      confirmationToken: applied.token,
    });
  expect(applied).toMatchObject({ status: 'applied' });

  await core.settings.set({ key: 'labs.projects', value: true });
  await expect(page.getByTestId('shell.titlebar')).toBeVisible();
  const { shell, timeline } = pagesFor(page);
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${project.id}`).click();
  await shell.runCommand('Show the Project timeline', 'shell.openTimeline');
  await expect(timeline.entries()).toHaveCount(1);
  await expect(timeline.entries().first()).toContainText('Renamed suite_orders (1 statement)');

  // Outside the app's data folder: the core refuses that one even for a path the user chose (ROB-99).
  const file = path.join(userFolder(), 'timeline.json');
  await stubFileDialogs(app, { save: file });
  await timeline.export();
  await expect.poll(() => existsSync(file)).toBe(true);
  const exported = JSON.parse(readFileSync(file, 'utf8')) as TimelineEvent[];
  expect(exported).toEqual([
    expect.objectContaining({
      kind: 'structureChange',
      environmentKey: 'production',
      targetRef: connection.id,
    }),
  ]);
});
