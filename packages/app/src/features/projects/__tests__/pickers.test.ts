import { afterEach, describe, expect, it, vi } from 'vitest';

import { useProjectsStore } from '../stores/projects';
import {
  byTestId,
  click,
  mountProjects,
  openMenu,
  PROJECT_IDS,
  settle,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Suite integration §5.1, I4 task 2: the Project and environment pickers, their commands, and Open folder as Project.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  document.documentElement.style.removeProperty('--accent-window');
});

const accent = (): string => document.documentElement.style.getPropertyValue('--accent-window');
const paletteIds = (): string[] => app?.shell.commands.paletteCommands().map((c) => c.id) ?? [];

async function type(testId: string, value: string): Promise<void> {
  const input = (await waitFor(testId)) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

describe('pickers', () => {
  it('start on No Project, list the Projects, and switch Project and environment', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    expect((await waitFor('projects.picker.trigger')).textContent).toContain('No Project');
    expect(byTestId('projects.environment.trigger')).toBeNull();

    await openMenu('projects.picker.trigger');
    expect(
      byTestId(`projects.picker.project.${PROJECT_IDS.oldShop}`)?.getAttribute('data-disabled'),
    ).not.toBeNull();
    await click(`projects.picker.project.${PROJECT_IDS.shop}`);
    await until(() => byTestId('projects.picker.trigger')?.textContent?.includes('shop') === true);
    const trigger = await waitFor('projects.environment.trigger');
    expect(trigger.textContent).toContain('Local');
    // Its trigger is the environment pill (design language D3).
    expect(trigger.querySelector('[data-testid="shared.environmentBadge.local"]')).not.toBeNull();

    await openMenu('projects.environment.trigger');
    await click('projects.environment.production');
    await until(() => accent() === 'var(--env-production)');
    expect(app.shell.workspace.activeProject).toEqual({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
    });

    await openMenu('projects.picker.trigger');
    await click('projects.picker.none');
    await until(() => accent() === '');
    expect(byTestId('projects.environment.trigger')).toBeNull();
  });

  it('switch through commands, which show in the palette only with the flag on', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    expect(paletteIds()).toEqual(
      expect.arrayContaining(['projects.open', 'projects.switch', 'projects.manage']),
    );
    expect(paletteIds()).not.toContain('projects.switchEnvironment');
    await app.shell.commands.execute('projects.switch', { projectId: PROJECT_IDS.shop });
    await app.shell.commands.execute('projects.switchEnvironment', { environmentKey: 'staging' });
    expect(app.shell.workspace.activeProject?.environmentKey).toBe('staging');
    expect(paletteIds()).toContain('projects.switchEnvironment');

    await app.shell.settings.set('labs.projects', false);
    await settle();
    expect(paletteIds().filter((id) => id.startsWith('projects.'))).toEqual([]);
    // The title bar stays (design language D3); its pickers go.
    expect(byTestId('shell.titlebar')).not.toBeNull();
    expect(byTestId('projects.picker.trigger')).toBeNull();
    expect(byTestId('projects.environment.trigger')).toBeNull();
  });

  it('opens a folder as a Project: detected facts, name and environments, then it is active', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    void app.shell.commands.execute('projects.open');
    await type('shell.dialog.input', '/Users/dev/Code/site');
    await click('shell.dialog.confirm');
    const dialog = await waitFor('projects.openFolder');
    expect(dialog.textContent).toContain('/Users/dev/Code/site');
    await until(() => byTestId('projects.facts.node')?.textContent === '^22');
    expect((byTestId('projects.openFolder.name') as HTMLInputElement).value).toBe('site');
    await click('projects.environments.add');
    await click('projects.openFolder.create');
    await until(() => byTestId('projects.openFolder') === null);
    const store = useProjectsStore();
    expect(store.active?.project.name).toBe('site');
    expect(store.active?.project.environments.map((e) => e.key)).toEqual(['local', 'new-environment']);
  });

  // UI clarity audit 2, item 36: the dialog can't tell before Create whether the folder has a project file (that needs
  // the core), so its hint says what happens either way, and a file that wins says so once the Project exists.
  it('says the project file brought the environments, leaving out the ones typed here', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    app.mock.state.projectRecords.delete(PROJECT_IDS.shop);
    const show = vi.spyOn(app.shell.toasts, 'show');
    void app.shell.commands.execute('projects.open');
    await type('shell.dialog.input', '/Users/dev/Code/shop');
    await click('shell.dialog.confirm');
    expect((await waitFor('projects.openFolder.environmentsHint')).textContent).toContain(
      'If the folder has a project file, its environments are used and these are left out.',
    );
    await click('projects.environments.add');
    await click('projects.openFolder.create');
    await until(() => byTestId('projects.openFolder') === null);
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'info', title: 'Environments come from the project file' }),
    );
    expect(show.mock.calls[0]?.[0].description).toContain('The ones typed in the dialog were left out.');
    expect(useProjectsStore().active?.project.environments.map((e) => e.key)).not.toContain(
      'new-environment',
    );
  });

  // Review of #568: nothing was left out when the user kept the default environment.
  it("names the project file's environments without a left-out line when none were typed", async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    app.mock.state.projectRecords.delete(PROJECT_IDS.shop);
    const show = vi.spyOn(app.shell.toasts, 'show');
    void app.shell.commands.execute('projects.open');
    await type('shell.dialog.input', '/Users/dev/Code/shop');
    await click('shell.dialog.confirm');
    await click('projects.openFolder.create');
    await until(() => byTestId('projects.openFolder') === null);
    const toast = show.mock.calls[0]?.[0];
    expect(toast?.title).toBe('Environments come from the project file');
    expect(toast?.description).toContain("The folder's project file sets them:");
    expect(toast?.description).not.toContain('left out');
  });

  it('says nothing about a project file when the folder has none', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    const show = vi.spyOn(app.shell.toasts, 'show');
    void app.shell.commands.execute('projects.open');
    await type('shell.dialog.input', '/Users/dev/Code/site');
    await click('shell.dialog.confirm');
    await click('projects.openFolder.create');
    await until(() => byTestId('projects.openFolder') === null);
    expect(show).not.toHaveBeenCalled();
  });

  it('the Project folder picker grants project', async () => {
    app = await mountProjects();
    Object.assign(app.shell.platform, { isElectron: true });
    const openDirectory = vi
      .spyOn(app.shell.platform, 'openDirectory')
      .mockResolvedValue('/Users/dev/Code/site');
    void app.shell.commands.execute('projects.open');
    await waitFor('projects.openFolder');
    expect(openDirectory).toHaveBeenCalledWith(expect.objectContaining({ grant: 'project' }));
  });

  it('shows why a folder cannot be opened', async () => {
    app = await mountProjects();
    void app.shell.commands.execute('projects.open');
    await type('shell.dialog.input', '/Users/dev/Code/shop');
    await click('shell.dialog.confirm');
    await click('projects.openFolder.create');
    expect((await waitFor('shared.errorBlock')).textContent).toContain('already uses');
  });
});
