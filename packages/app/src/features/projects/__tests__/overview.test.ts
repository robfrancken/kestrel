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

// The wrapper's default variant renders no data-variant, so the primary button is the one without it.
const DEFAULT_BUTTONS = 'button:not([data-variant]), button[data-variant="default"]';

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

const primaries = (root: Element | null): number => root?.querySelectorAll(DEFAULT_BUTTONS).length ?? 0;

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
    expect(byTestId('projects.environments.save')?.matches(DEFAULT_BUTTONS)).toBe(true);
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
