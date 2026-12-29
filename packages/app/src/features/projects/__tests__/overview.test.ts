import { afterEach, describe, expect, it, vi } from 'vitest';

import { PRIMARY_BUTTON } from '#app/shared/components/__tests__/buttons';
import { useProjectsStore } from '../stores/projects';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountProjects,
  openMenu,
  PROJECT_IDS,
  projectsPage,
  SAVED_SERVER_IDS,
  settle,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Suite integration §5.3, I4 task 3, against the mock's `projects` scenario; the Projects page (UI design pass, UI-9,
// board ProjPage).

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

const textOfWhere = (): string => byTestId('projects.overview.where')?.textContent?.trim() ?? '';

describe('the Projects page', () => {
  it('is a page in the main area, not a dialog, and Escape goes back', async () => {
    await overviewOf(PROJECT_IDS.shop);
    expect(projectsPage(app)).toBe(PROJECT_IDS.shop);
    expect(byTestId('shell.page')?.contains(byTestId('projects.overview'))).toBe(true);
    expect(byTestId('shell.dialog')).toBeNull();
    byTestId('projects.overview')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await until(() => byTestId('projects.overview') === null);
    expect(projectsPage(app)).toBeNull();
  });

  it('lists every Project under "All projects", and a row opens its page', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await click('projects.page.allProjects');
    await waitFor('projects.list');
    expect(projectsPage(app)).toBe('all');
    expect(byTestId('projects.list')?.textContent).toContain('3 Projects on this computer.');
    expect(byTestId(`projects.overview.project.${PROJECT_IDS.shop}`)?.getAttribute('aria-current')).toBe(
      'true',
    );
    expect(byTestId(`projects.overview.project.${PROJECT_IDS.oldShop}`)?.textContent).toContain(
      'Folder missing',
    );
    // UI design pass v2, board ProjList: each card counts what its environments link, as grey pills.
    await until(() => byTestId(`projects.list.${PROJECT_IDS.shop}.databases`) !== null);
    expect(byTestId(`projects.list.${PROJECT_IDS.shop}.databases`)?.textContent).toMatch(/database/);
    await click(`projects.overview.project.${PROJECT_IDS.broken}`);
    await until(() => byTestId('projects.overview.name')?.textContent === 'broken');
  });

  it('heads a Project with its folder, its environments and where they live, and Edit environments', async () => {
    await overviewOf(PROJECT_IDS.shop);
    expect(byTestId('projects.overview.name')?.textContent).toBe('shop');
    const folder = byTestId('projects.overview.folder');
    expect(folder?.textContent).toContain('/Users/dev/Code/shop');
    expect(folder?.textContent).toContain('3 environments');
    expect(byTestId('projects.overview.where')?.textContent?.trim()).toBe('Shared in the project file');
    // Calm-UI pass: a page header carries no icon tile; the sidebar already says where you are.
    expect(byTestId('projects.page.header')?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    const header = byTestId('projects.page.header');
    expect(
      [...(header?.querySelectorAll(PRIMARY_BUTTON) ?? [])].map((b) => b.getAttribute('data-testid')),
    ).toEqual(['projects.overview.editEnvironments']);
    expect(byTestId('projects.overview.editEnvironments')?.textContent?.trim()).toBe('Edit environments');
    // Nothing else on the page is a main action.
    expect(byTestId('projects.overview.detail')?.querySelectorAll(PRIMARY_BUTTON)).toHaveLength(1);
  });

  it('shows each environment as a card: its name, its protection as a badge, and its links as rows', async () => {
    await overviewOf(PROJECT_IDS.shop);
    const production = await waitFor('projects.overview.environment.production');
    expect(production.querySelector('h2')?.textContent?.trim()).toBe('Production');
    await until(() => byTestId('projects.overview.protection.production') !== null);
    const protection = byTestId('projects.overview.protection.production');
    expect(protection?.getAttribute('data-tone')).toBe('danger');
    expect(protection?.textContent).toContain('Read-only');
    // The whole sentence is its tooltip, and screen readers hear it. The team's floor blocks deploys to production.
    expect(protection?.getAttribute('title')).toBe(
      'Code runs start read-only. Changes show a preview first. Deletions need you to type the name. Deploys are blocked.',
    );
    expect(byTestId('projects.overview.protection.local')?.textContent).toContain('Runs freely');
    const database = await waitFor(`projects.overview.link.database.connection.${CONNECTION_IDS.prodEu}`);
    const server = await waitFor(`projects.overview.link.shared.server.${SAVED_SERVER_IDS.shopProd}`);
    expect(database.textContent).toContain('Database');
    expect(server.textContent).toContain('Server');
    // Board order: Database, then Server.
    expect(database.compareDocumentPosition(server) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(byTestId(`projects.overview.open.${SAVED_SERVER_IDS.shopProd}`)?.textContent?.trim()).toBe('Open');

    // Local has no Server yet: its row says so and offers Link one.
    const none = await waitFor('projects.overview.none.local.shared.server');
    expect(none.textContent).toContain('No server yet');
    expect(byTestId('projects.overview.linkOne.local.shared.server')?.textContent?.trim()).toBe('Link one');
  });

  it("links a Server from an empty row's Link one", async () => {
    await overviewOf(PROJECT_IDS.shop);
    await openMenu('projects.overview.linkOne.local.shared.server');
    await click(`projects.overview.linkTarget.local.${SAVED_SERVER_IDS.shopProd}`);
    await waitFor(`projects.overview.link.shared.server.${SAVED_SERVER_IDS.shopProd}`);
    await until(() => byTestId('projects.overview.none.local.shared.server') === null);
  });

  it('shows an invalid project file as the one notice, with its line', async () => {
    await overviewOf(PROJECT_IDS.broken);
    const notice = await waitFor('projects.file.invalid');
    expect(notice.getAttribute('data-tone')).toBe('failed');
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

  it('shows the .env database as a quiet notice with Copy, and no secret', async () => {
    await overviewOf(PROJECT_IDS.shop);
    const notice = await waitFor('projects.overview.envSuggestion');
    expect(notice.getAttribute('data-tone')).toBe('info');
    expect(notice.textContent).toContain('The .env file names a database:');
    expect(notice.textContent).toContain('mysql');
    expect(notice.textContent).not.toContain('password');
    const write = vi.spyOn(app!.shell.platform.clipboard, 'writeText').mockResolvedValue(undefined);
    await click('projects.overview.copySuggestion');
    await until(() => write.mock.calls.length > 0);
    expect(write).toHaveBeenCalledWith('mysql · shop@127.0.0.1:3306 · shop');
  });

  // 2.84.0 (workflow 5): Add as a connection beside Copy hands the Project to {applet.database}'s form, filled from
  // the Project's .env by the core; nothing is saved here.
  it("offers Add as a connection, which hands the Project to the database applet's form", async () => {
    await overviewOf(PROJECT_IDS.shop);
    await waitFor('projects.overview.envSuggestion');
    const execute = vi.spyOn(app!.shell.commands, 'execute');
    await click('projects.overview.addConnection');
    expect(execute).toHaveBeenCalledWith('database.createConnectionFromEnv', {
      projectId: PROJECT_IDS.shop,
      payload: {},
    });
  });

  // UI clarity audit 2, item 18: Manage Projects… with none opens the list's empty state, whose button is the one way
  // in, rather than a folder picker out of nowhere.
  it('opens on its empty state when there are no Projects, which offers Open a project folder…', async () => {
    app = await mountProjects();
    // Manage Projects… reads the Projects again first.
    app.mock.state.projectRecords.clear();
    await app.shell.commands.execute('projects.manage');
    expect((await waitFor('projects.overview.empty')).textContent).toContain('No Project to show');
    expect(byTestId('shell.dialog')).toBeNull();
    const open = await waitFor('projects.overview.empty.open');
    expect(open.textContent?.trim()).toBe('Open a project folder…');
    void click('projects.overview.empty.open');
    await waitFor('shell.dialog.input');
  });

  it("unlinking from a row's ··· menu removes the row", async () => {
    await overviewOf(PROJECT_IDS.shop);
    const row = `projects.overview.link.database.connection.${CONNECTION_IDS.stagingShop}`;
    await waitFor(row);
    await openMenu(`${row}.more`);
    await click(`projects.overview.unlink.${CONNECTION_IDS.stagingShop}`);
    await until(() => byTestId(row) === null);
    expect(app?.mock.state.projectLinks.some((l) => l.targetId === CONNECTION_IDS.stagingShop)).toBe(false);
  });

  it("links an existing connection from the environment's ··· menu", async () => {
    await overviewOf(PROJECT_IDS.shop);
    await openMenu('projects.overview.environment.local.more');
    await openMenu('projects.overview.linkExisting.local');
    await click(`projects.overview.linkTarget.local.${CONNECTION_IDS.devMaria}`);
    await waitFor(`projects.overview.link.database.connection.${CONNECTION_IDS.devMaria}`);
  });

  it('writes the project file from the ··· menu, which says it never commits', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    const blog = await app.shell.core.client.projects.create({ rootPath: '/Users/dev/Code/blog' });
    await until(() => useProjectsStore().byId(blog.id) !== undefined);
    useProjectsStore().select(blog.id);
    await app.shell.commands.execute('projects.showOverview');
    const folder = await waitFor('projects.overview.folder');
    expect(folder.textContent).toContain('1 environment');
    expect(textOfWhere()).toBe('Only on this computer');
    await openMenu('projects.page.header.more');
    expect((await waitFor('projects.file.save')).textContent).toContain('Write project file');
    expect(byTestId('projects.file.saveHint')?.textContent).toContain('doesn’t commit');
    await click('projects.file.save');
    await until(() => byTestId('projects.overview.folder')?.getAttribute('data-file-state') === 'ok');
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

  it('names the select Environment and warns, then asks on Save, when a tag gets looser', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await click('projects.overview.editEnvironments');
    // UI design pass v2, board ProjEnvs: the level is a segmented control, with the protection it gives as a badge.
    const select = await waitFor('projects.environments.tag.production');
    expect(select.getAttribute('aria-label')).toBe('Environment level');
    expect(byTestId('projects.environments.protection.production')?.textContent?.trim()).toBe('Read-only');
    expect(byTestId('projects.environments.tagHelp')?.textContent).toContain('how careful');
    expect(byTestId('projects.environments.looser.production')).toBeNull();

    // Local → Staging is stricter: no warning.
    await click('projects.environments.tag.local.staging');
    await settle(20);
    expect(byTestId('projects.environments.looser.local')).toBeNull();

    await click('projects.environments.tag.production.development');
    await waitFor('projects.environments.looser.production');
    void click('projects.environments.save');
    const dialog = await waitFor('shell.dialog');
    expect(dialog.textContent).toContain('Production');
    await click('shell.dialog.cancel');
    await settle(20);
    expect(
      useProjectsStore()
        .byId(PROJECT_IDS.shop)
        ?.environments.find((e) => e.key === 'production')?.tag,
    ).toBe('production');

    void click('projects.environments.save');
    await waitFor('shell.dialog');
    await click('shell.dialog.confirm');
    await until(
      () =>
        useProjectsStore()
          .byId(PROJECT_IDS.shop)
          ?.environments.find((e) => e.key === 'production')?.tag === 'development',
    );
  });

  it('the environments editor has Save as its only main action', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await click('projects.overview.editEnvironments');
    await waitFor('projects.environments.editor');
    expect(byTestId('projects.overview.editEnvironments')).toBeNull();
    const primaries = [...(byTestId('projects.overview.detail')?.querySelectorAll(PRIMARY_BUTTON) ?? [])];
    expect(primaries.map((b) => b.getAttribute('data-testid'))).toEqual(['projects.environments.save']);
    expect(byTestId('projects.environments.cancel')?.getAttribute('data-variant')).toBe('secondary');
  });

  it('asks before deleting a Project, saying what it deletes, and keeps it on Cancel', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await openMenu('projects.page.header.more');
    expect((await waitFor('projects.overview.remove')).textContent).toContain('Delete Project…');
    void click('projects.overview.remove');
    const dialog = await waitFor('shell.dialog');
    expect(dialog.textContent).toContain('timeline');
    expect(dialog.textContent).toContain('deploy history');
    expect(dialog.textContent).toContain('code runs');
    expect(dialog.textContent).toContain("can't be undone");
    expect(byTestId('shell.dialog.confirm')?.textContent?.trim()).toBe('Delete Project');
    await click('shell.dialog.cancel');
    await settle(20);
    expect(useProjectsStore().byId(PROJECT_IDS.shop)).not.toBeUndefined();
  });

  it('runs a hand-off for a linked connection: switches to it and opens it, leaving the page', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await click(`projects.overview.open.${CONNECTION_IDS.localSqlite}`);
    await until(() => app?.shell.workspace.activeConnectionId === CONNECTION_IDS.localSqlite);
    expect(byTestId('projects.overview')).toBeNull();
  });

  it('ends with a Timeline card of the three newest events, whose See all shows the Timeline', async () => {
    await overviewOf(PROJECT_IDS.shop);
    const card = await waitFor('projects.overview.timelineCard');
    await until(() => card.querySelectorAll('[data-testid^="projects.overview.event."]').length === 3);
    expect(card.querySelector('h2')?.textContent).toContain('Timeline');
    await click('projects.overview.timelineAll');
    await waitFor('projects.timeline');
  });

  it('shows the timeline as a view of the page, with the Project as its way back', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await openMenu('projects.page.header.more');
    await click('projects.overview.timeline');
    await waitFor('projects.timeline');
    expect(byTestId('projects.page.backToProject')?.textContent?.trim()).toBe('← shop');
    await click('projects.page.backToProject');
    await waitFor('projects.overview.environment.production');
    expect(byTestId('projects.timeline')).toBeNull();
  });

  it('folds what detection found under "More"', async () => {
    await overviewOf(PROJECT_IDS.shop);
    expect(byTestId('projects.facts.php')).toBeNull();
    await click('projects.overview.detected.toggle');
    expect((await waitFor('projects.facts.php')).textContent).toBe('^8.3');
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
