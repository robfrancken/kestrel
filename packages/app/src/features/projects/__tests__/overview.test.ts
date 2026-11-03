import { afterEach, describe, expect, it } from 'vitest';

import { PRIMARY_BUTTON } from '#app/shared/components/__tests__/buttons';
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

  // UI clarity audit 2, item 18: Manage Projects… with none opens the overview's empty state, whose button is the one
  // way in, rather than a folder picker out of nowhere.
  it('opens on its empty state when there are no Projects, which offers Open folder as Project…', async () => {
    app = await mountProjects();
    // Manage Projects… reads the Projects again first.
    app.mock.state.projectRecords.clear();
    await app.shell.commands.execute('projects.manage');
    expect((await waitFor('projects.overview.empty')).textContent).toContain('No Project to show');
    expect(byTestId('shell.dialog')).toBeNull();
    const open = await waitFor('projects.overview.empty.open');
    expect(open.textContent?.trim()).toBe('Open folder as Project…');
    void click('projects.overview.empty.open');
    await waitFor('shell.dialog.input');
    expect(byTestId('projects.overview')).toBeNull();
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

  it('writes the project file from Local only, and says it never commits', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    const blog = await app.shell.core.client.projects.create({ rootPath: '/Users/dev/Code/blog' });
    await until(() => useProjectsStore().byId(blog.id) !== undefined);
    useProjectsStore().select(blog.id);
    await app.shell.commands.execute('projects.showOverview');
    expect((await waitFor('projects.file.save')).textContent?.trim()).toBe('Write project file');
    expect(byTestId('projects.file.saveHint')?.textContent).toContain('doesn’t commit');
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

  it('names the select Environment and warns, then asks on Save, when a tag gets looser', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await click('projects.overview.editEnvironments');
    const select = (await waitFor('projects.environments.tag.production')) as HTMLSelectElement;
    expect(select.getAttribute('aria-label')).toBe('Environment level');
    expect(byTestId('projects.environments.tagHelp')?.textContent).toContain('how careful');
    expect(byTestId('projects.environments.looser.production')).toBeNull();

    // Local → Staging is stricter: no warning.
    const local = byTestId('projects.environments.tag.local') as HTMLSelectElement;
    local.value = 'staging';
    local.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(20);
    expect(byTestId('projects.environments.looser.local')).toBeNull();

    select.value = 'development';
    select.dispatchEvent(new Event('change', { bubbles: true }));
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

  it('asks before deleting a Project, saying what it deletes, and keeps it on Cancel', async () => {
    await overviewOf(PROJECT_IDS.shop);
    expect(byTestId('projects.overview.remove')?.textContent).toContain('Delete Project…');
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

const primaries = (root: Element | null): number => root?.querySelectorAll(PRIMARY_BUTTON).length ?? 0;

describe('Project overview: the design language (D4)', () => {
  it('draws each environment as a card with one primary action', async () => {
    await overviewOf(PROJECT_IDS.shop);
    const cards = document.querySelectorAll('[data-testid^="projects.overview.environment."]');
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      expect(card.className).toContain('bg-surface-1');
      expect(card.className).toContain('rounded-xl');
      expect(primaries(card)).toBe(1);
    }
  });

  it('the environments editor has Save as its only primary action', async () => {
    await overviewOf(PROJECT_IDS.shop);
    await click('projects.overview.editEnvironments');
    const editor = await waitFor('projects.environments.editor');
    const section = editor.closest('section');
    expect(primaries(section)).toBe(1);
    expect(byTestId('projects.environments.save')?.matches(PRIMARY_BUTTON)).toBe(true);
    expect(byTestId('projects.environments.cancel')?.getAttribute('data-variant')).toBe('outline');
  });

  it('shows an invalid project file as a soft danger callout', async () => {
    await overviewOf(PROJECT_IDS.broken);
    const banner = await waitFor('projects.file.invalid');
    expect(banner.className).toContain('bg-danger-soft');
    expect(banner.className).toContain('text-danger');
    expect(banner.className).not.toContain('bg-warning-soft');
  });

  it('shows a local-only project file as a soft warning callout, and a saved one as plain text', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    const blog = await app.shell.core.client.projects.create({ rootPath: '/Users/dev/Code/blog' });
    await until(() => useProjectsStore().byId(blog.id) !== undefined);
    useProjectsStore().select(blog.id);
    await app.shell.commands.execute('projects.showOverview');
    const banner = await waitFor('projects.file.absent');
    expect(banner.className).toContain('bg-warning-soft');
    expect(banner.className).toContain('text-warning');
    expect(banner.className).not.toContain('bg-danger-soft');
    await click('projects.file.save');
    const ok = await waitFor('projects.file.ok');
    expect(ok.className).not.toContain('bg-warning-soft');
    expect(ok.className).not.toContain('bg-danger-soft');
  });
});
