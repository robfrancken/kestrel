import { afterEach, describe, expect, it, vi } from 'vitest';

import { PROJECT_FILE } from '#app/shared/project-file';
import { useProjectsStore } from '../stores/projects';
import { useProjectsUiStore } from '../stores/ui';
import { byTestId, click, hold, mountProjects, settle, until, waitFor, type TestApp } from './helpers';

// Follow-up from #568: Open folder as Project asks projects.detect for the folder's project file first (2.52.0). The
// environments editor shows only when there is no file; a valid file says it brings the environments; an invalid one
// says it can't be read and stays untouched.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const SHOP = '/Users/dev/Code/shop';
const SITE = '/Users/dev/Code/site';
const BROKEN = '/Users/dev/Code/broken';

/** Mounts the projects scenario with no Projects, so every fixture folder can be opened. */
async function mountEmpty(): Promise<TestApp> {
  const mounted = await mountProjects();
  await until(() => useProjectsStore().projects.length === 3);
  mounted.mock.state.projectRecords.clear();
  return mounted;
}

const openFolder = async (rootPath: string): Promise<void> => {
  useProjectsUiStore().openFolder = rootPath;
  await waitFor('projects.openFolder');
};

describe('Open folder as Project', () => {
  it('shows the environments editor when the folder has no project file', async () => {
    app = await mountEmpty();
    const show = vi.spyOn(app.shell.toasts, 'show');
    await openFolder(SITE);
    expect((await waitFor('projects.openFolder.environmentsHint')).textContent).toContain(
      "This folder has no project file, so these become the Project's environments.",
    );
    await click('projects.environments.add');
    await click('projects.openFolder.create');
    await until(() => byTestId('projects.openFolder') === null);
    expect(useProjectsStore().active?.project.environments.map((e) => e.key)).toEqual([
      'local',
      'new-environment',
    ]);
    expect(show).not.toHaveBeenCalled();
  });

  it('hides the editor and names the file when the folder has a valid project file', async () => {
    app = await mountEmpty();
    const show = vi.spyOn(app.shell.toasts, 'show');
    await openFolder(SHOP);
    expect((await waitFor('projects.openFolder.fileState')).textContent?.trim()).toBe(
      `Environments come from ${PROJECT_FILE} in this folder.`,
    );
    expect(byTestId('projects.environments.add')).toBeNull();
    await click('projects.openFolder.create');
    await until(() => byTestId('projects.openFolder') === null);
    expect(useProjectsStore().active?.project.environments.map((e) => e.key)).toEqual([
      'local',
      'staging',
      'production',
    ]);
    const toast = show.mock.calls[0]?.[0];
    expect(toast?.title).toBe('Environments come from the project file');
    expect(toast?.description).not.toContain('left out');
  });

  it("says an invalid project file can't be read and stays untouched", async () => {
    app = await mountEmpty();
    await openFolder(BROKEN);
    expect((await waitFor('projects.openFolder.fileState')).textContent).toContain(
      `${PROJECT_FILE} in this folder can't be read. It stays untouched`,
    );
    expect(byTestId('projects.environments.add')).toBeNull();
    await click('projects.openFolder.create');
    await until(() => byTestId('projects.openFolder') === null);
    expect(useProjectsStore().active?.project.fileState).toBe('invalid');
  });

  it('holds Create and the editor back while it checks the folder', async () => {
    app = await mountEmpty();
    const held = hold(app, 'projects.detect');
    await openFolder(SITE);
    await settle(20);
    expect(byTestId('projects.openFolder.createBlocked')?.textContent?.trim()).toBe(
      'Checking the folder for a project file…',
    );
    expect(byTestId('projects.environments.add')).toBeNull();
    held.release();
    await waitFor('projects.environments.add');
    expect(byTestId('projects.openFolder.createBlocked')).toBeNull();
  });

  it("shows the new folder's state when a pick replaces one still being checked", async () => {
    app = await mountEmpty();
    const held = hold(app, 'projects.detect');
    await openFolder(SHOP);
    await openFolder(SITE);
    held.release();
    await waitFor('projects.environments.add');
    await settle(20);
    expect(byTestId('projects.openFolder.path')?.textContent).toContain('site');
    expect(byTestId('projects.openFolder.fileState')).toBeNull();
  });
});
