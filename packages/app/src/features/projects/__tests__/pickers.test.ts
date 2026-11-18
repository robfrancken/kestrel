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

// Suite integration §5.1, I4 task 2, UI design pass UI-1: the sidebar's Project switcher (the Project and environment
// pickers combined), its commands, and Open folder as Project.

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
  it('finds a Project by name, and marks a broken project file (board ShellProject v2)', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    await openMenu('projects.picker.trigger');
    const shop = await waitFor(`projects.picker.project.${PROJECT_IDS.shop}`);
    // A menu row is its words: no tile (the icon rule).
    expect(shop.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(byTestId(`projects.picker.project.${PROJECT_IDS.broken}.fileError`)?.textContent?.trim()).toBe(
      'File error',
    );
    await type('projects.picker.find', 'brok');
    expect(byTestId(`projects.picker.project.${PROJECT_IDS.shop}`)).toBeNull();
    expect(byTestId(`projects.picker.project.${PROJECT_IDS.broken}`)).not.toBeNull();
    expect(byTestId('projects.picker.none')?.textContent?.trim()).toBe('Not in a Project');
  });

  it('start on No Project, list the Projects, and switch Project and environment', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    expect((await waitFor('projects.picker.trigger')).textContent).toContain('No Project');
    expect(byTestId('projects.environment.trigger')).toBeNull();
    // It sits at the top of the sidebar.
    expect(byTestId('projects.picker.trigger')?.closest('[data-testid="shell.switcher"]')).not.toBeNull();

    await openMenu('projects.picker.trigger');
    expect(
      byTestId(`projects.picker.project.${PROJECT_IDS.oldShop}`)?.getAttribute('data-disabled'),
    ).not.toBeNull();
    await click(`projects.picker.project.${PROJECT_IDS.shop}`);
    await until(() => byTestId('projects.picker.trigger')?.textContent?.includes('shop') === true);
    // The Project switcher shows the name alone; the environment has its own switcher under it.
    const trigger = await waitFor('projects.picker.trigger');
    expect(byTestId('projects.switcher.name')?.textContent).toBe('shop');
    expect(trigger.textContent).not.toContain('Local');
    expect(trigger.getAttribute('aria-label')).toBe('Project: shop');
    const environment = await waitFor('projects.environment.trigger');
    expect(byTestId('projects.environment.name')?.textContent).toBe('Local');
    // The environment's colour shows only as a small dot (UI design pass §1.1).
    expect(
      environment.querySelector('[data-testid="shared.connectionColorDot"]')?.getAttribute('style'),
    ).toContain('var(--env-local)');
    expect(environment.getAttribute('aria-label')).toBe('Environment: Local (Local)');

    // The Project menu holds only Projects.
    await openMenu('projects.picker.trigger');
    expect(byTestId(`projects.picker.project.${PROJECT_IDS.shop}`)).not.toBeNull();
    expect(byTestId('projects.environment.menu')).toBeNull();
    expect(byTestId('projects.environment.production')).toBeNull();
    await click('projects.picker.project.' + PROJECT_IDS.shop);

    // The environment menu: each environment with what its protection does, then Edit environments….
    await openMenu('projects.environment.trigger');
    expect(byTestId('projects.picker.menu')).toBeNull();
    await until(() => (byTestId('projects.environment.production.protection')?.textContent ?? '') !== '');
    expect(byTestId('projects.environment.edit')).not.toBeNull();
    // v2 (board ShellEnv): a heading naming the Project; each row its colour's dot (no tile) and its protection as a
    // badge.
    expect(byTestId('projects.environment.heading')?.textContent?.trim()).toMatch(/^Environments of /);
    expect(byTestId('projects.environment.production')?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(
      byTestId('projects.environment.production')?.querySelector('[data-testid="shared.connectionColorDot"]'),
    ).not.toBeNull();
    expect(byTestId('projects.environment.production.protection')?.getAttribute('title')).not.toBe('');
    // UI hunt 4 (#14): a long environment name is cut in the menu; its row says it whole on hover.
    const name = byTestId('projects.environment.production')?.querySelector('span.truncate');
    expect(name?.getAttribute('title')).toBe(name?.textContent?.trim());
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

  // The maintainer, 2026-11-15: the switcher shows whenever a Project is open, so the window says where it is and its
  // menu can add an environment.
  it('shows the environment switcher when the Project has only Local, and the command opens its menu', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    await app.shell.commands.execute('projects.switch', { projectId: PROJECT_IDS.broken });
    await until(() => byTestId('projects.switcher.name')?.textContent === 'broken');
    expect(useProjectsStore().active?.project.environments.map((e) => e.tag)).toEqual(['local']);
    expect(await waitFor('projects.environment.trigger')).not.toBeNull();
    expect(app.shell.commands.enabled('projects.switchEnvironment')).toBe(true);
    await app.shell.commands.execute('projects.switchEnvironment');
    expect(await waitFor('projects.environment.menu')).not.toBeNull();
  });

  it('open from both commands without arguments', async () => {
    app = await mountProjects();
    await until(() => useProjectsStore().projects.length === 3);
    await app.shell.commands.execute('projects.switch');
    expect(await waitFor('projects.picker.menu')).not.toBeNull();
    await app.shell.commands.execute('projects.switch', { projectId: PROJECT_IDS.shop });
    await app.shell.commands.execute('projects.switchEnvironment');
    expect(await waitFor('projects.environment.menu')).not.toBeNull();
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
    // The title bar and the sidebar stay (design language D3); the switcher goes.
    expect(byTestId('shell.titlebar')).not.toBeNull();
    expect(byTestId('shell.switcher')).not.toBeNull();
    expect(byTestId('projects.picker.trigger')).toBeNull();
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
