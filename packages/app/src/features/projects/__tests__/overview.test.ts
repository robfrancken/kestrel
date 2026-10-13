import { afterEach, describe, expect, it } from 'vitest';

import { useProjectsStore } from '../stores/projects';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountProjects,
  openMenu,
  PROJECT_IDS,
  SAVED_SERVER_IDS,
  settle,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Suite integration §5.3, I4 task 3, against the mock's `projects` scenario.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function overviewOf(projectId: string): Promise<void> {
  app = await mountProjects();
  await until(() => useProjectsStore().projects.length === 3);
  useProjectsStore().select(projectId);
  await app.shell.commands.execute('projects.showOverview');
  await waitFor('projects.overview.detail');
  await settle(20);
}

describe('Project overview', () => {
  it('lists each environment with its links grouped by applet, and the file state', async () => {
    await overviewOf(PROJECT_IDS.shop);
    expect(byTestId('projects.overview.name')?.textContent).toBe('shop');
    expect(byTestId('projects.file.ok')).not.toBeNull();
    const production = await waitFor('projects.overview.environment.production');
    await until(() => production.querySelectorAll('li').length === 2);
    expect(production.textContent).toContain('Servers');
    expect(byTestId(`projects.overview.link.shared.server.${SAVED_SERVER_IDS.shopProd}`)).not.toBeNull();
    expect(byTestId(`projects.overview.link.database.connection.${CONNECTION_IDS.prodEu}`)).not.toBeNull();
    expect(byTestId('projects.facts.php')?.textContent).toBe('^8.3');
    expect(byTestId('projects.overview.envSuggestion')?.textContent).toContain('mysql');
    expect(byTestId('projects.overview.envSuggestion')?.textContent).not.toContain('password');
  });

  it('shows an invalid project file with its line', async () => {
    await overviewOf(PROJECT_IDS.broken);
    expect((await waitFor('projects.file.error')).textContent).toContain('Line 4');
  });

  it('shows Locate… for a missing folder, which points the Project at the new folder', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    useProjectsStore().select(PROJECT_IDS.shop);
    await app.shell.commands.execute('projects.manage');
    await click(`projects.overview.project.${PROJECT_IDS.oldShop}`);
    await waitFor('projects.overview.missing');
    void click('projects.overview.locate');
    const input = (await waitFor('shell.dialog.input')) as HTMLInputElement;
    input.value = '/Users/dev/Code/blog';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await click('shell.dialog.confirm');
    await until(() => byTestId('projects.overview.missing') === null);
    expect(useProjectsStore().byId(PROJECT_IDS.oldShop)?.rootPath).toBe('/Users/dev/Code/blog');
  });

  it('unlinking removes the row', async () => {
    await overviewOf(PROJECT_IDS.shop);
    const row = `projects.overview.link.database.connection.${CONNECTION_IDS.stagingShop}`;
    await waitFor(row);
    await click(`projects.overview.unlink.${CONNECTION_IDS.stagingShop}`);
    await until(() => byTestId(row) === null);
    expect(app?.mock.state.projectLinks.some((l) => l.targetId === CONNECTION_IDS.stagingShop)).toBe(false);
  });

  it('links an existing connection', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await openMenu('projects.overview.linkExisting.local');
    await click(`projects.overview.linkTarget.local.${CONNECTION_IDS.devMaria}`);
    await waitFor(`projects.overview.link.database.connection.${CONNECTION_IDS.devMaria}`);
  });

  it('saves to the repository from Local only', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    const blog = await app.shell.core.client.projects.create({ rootPath: '/Users/dev/Code/blog' });
    await until(() => useProjectsStore().byId(blog.id) !== undefined);
    useProjectsStore().select(blog.id);
    await app.shell.commands.execute('projects.showOverview');
    await click('projects.file.save');
    await waitFor('projects.file.ok');
  });

  it('asks before removing an environment, naming its links, and keeps it on Cancel', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await click('projects.overview.editEnvironments');
    await click('projects.environments.remove.staging');
    void click('projects.environments.save');
    const dialog = await waitFor('shell.dialog');
    await until(() => dialog.textContent?.includes('staging-shop') === true);
    await click('shell.dialog.cancel');
    await settle(20);
    expect(
      useProjectsStore()
        .byId(PROJECT_IDS.shop)
        ?.environments.map((e) => e.key),
    ).toContain('staging');

    void click('projects.environments.save');
    await waitFor('shell.dialog');
    await click('shell.dialog.confirm');
    await until(
      () =>
        !useProjectsStore()
          .byId(PROJECT_IDS.shop)
          ?.environments.some((e) => e.key === 'staging'),
    );
    expect(byTestId('projects.overview.environment.staging')).toBeNull();
  });

  it('runs a hand-off for a linked connection: switches to it and opens it', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await click(`projects.overview.open.${CONNECTION_IDS.localSqlite}`);
    await until(() => app?.shell.workspace.activeConnectionId === CONNECTION_IDS.localSqlite);
    expect(byTestId('projects.overview')).toBeNull();
  });

  it('updates when another window changes the Project', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await app?.mock.createClient({ windowId: 'w-other' }).projects.update({
      projectId: PROJECT_IDS.shop,
      patch: { name: 'shop-two' },
    });
    await until(() => byTestId('projects.overview.name')?.textContent === 'shop-two');
  });
});
