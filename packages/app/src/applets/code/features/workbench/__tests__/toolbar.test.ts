import { afterEach, describe, expect, it, vi } from 'vitest';

import { useRunsStore } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  click,
  mountCode,
  openMenu,
  openScratchpad,
  otherWindow,
  showCode,
  PROJECT_IDS,
  settle,
  until,
  waitFor,
  watchParams,
  watchToasts,
  type TestApp,
} from './helpers';

// Run-code C4 task 4, Review Focus 4: the target chip and what Run sends for each choice, the rollback toggle's
// defaults, confirmation in production, and configuring an environment's target.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const rollback = (): HTMLElement | null => byTestId('code.toolbar.rollback');
const rollbackOn = (): boolean => rollback()?.getAttribute('aria-checked') === 'true';
const shownTab = () => useWorkbenchTabsStore().active;

async function choose(item: string): Promise<void> {
  await openMenu('code.target.trigger');
  await click(item);
  await settle(20);
}

describe('the target chip', () => {
  it("starts on the window's environment for the active Project's scratchpad and names its target", async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await until(() => (byTestId('code.target.trigger')?.textContent ?? '').includes('docker laravel.test'));
    expect(byTestId('code.target.trigger')?.textContent).toContain('Local');
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'production' });
    await until(() => (byTestId('code.target.trigger')?.textContent ?? '').includes('server shop-prod'));
    expect(byTestId('code.target.trigger')?.textContent).toContain('Production');
  });

  it("starts on a global scratchpad's own place: no folder", async () => {
    app = await mountCode();
    await openScratchpad(app, 'scratch');
    await until(() => (byTestId('code.target.trigger')?.textContent ?? '').includes('No folder'));
  });

  it('warns when the environment cannot run', async () => {
    app = await mountCode();
    await otherWindow(app).projects.unlink({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
      applet: 'shared',
      kind: 'server',
      targetId: (await otherWindow(app).servers.list())[0]?.id ?? '',
    });
    await openScratchpad(app, 'users');
    await choose('code.target.environment.production');
    expect((await waitFor('code.target.warning')).getAttribute('title')).toContain('Server');
  });
});

describe('Run', () => {
  it('sends the environment, a picked folder, or neither', async () => {
    app = await mountCode();
    const sent = watchParams(app, 'code.run');
    await openScratchpad(app, 'users');
    await click('code.toolbar.run');
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({
      code: 'User::latest()->first();',
      scratchpadId: expect.any(String) as string,
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
    });
    await until(() => !useRunsStore().running(shownTab()?.id ?? ''));

    vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValueOnce('/Users/dev/Code/blog');
    await choose('code.target.folder');
    expect(shownTab()?.target).toEqual({ kind: 'folder', path: '/Users/dev/Code/blog' });
    await click('code.toolbar.run');
    await until(() => sent.length === 2);
    expect(sent[1]).toMatchObject({ target: { kind: 'local', path: '/Users/dev/Code/blog' } });
    expect(sent[1]).not.toHaveProperty('projectId');
    await until(() => !useRunsStore().running(shownTab()?.id ?? ''));

    await choose('code.target.none');
    await click('code.toolbar.run');
    await until(() => sent.length === 3);
    expect(sent[2]).not.toHaveProperty('projectId');
    expect(sent[2]).not.toHaveProperty('target');
  });

  it('runs once when Run is pressed twice before the first answer', async () => {
    app = await mountCode();
    const sent = watchParams(app, 'code.run');
    await openScratchpad(app, 'scratch');
    const first = app.shell.commands.execute('code.run');
    const second = app.shell.commands.execute('code.run');
    await Promise.all([first, second]);
    await until(() => useRunsStore().current(shownTab()?.id ?? '')?.finished != null);
    await settle(50);
    expect(sent).toHaveLength(1);
  });

  it('offers Cancel only while running', async () => {
    app = await mountCode();
    await openScratchpad(app, 'scratch');
    const view = shownTab();
    const cancel = (): HTMLButtonElement | null =>
      byTestId('code.toolbar.cancel') as HTMLButtonElement | null;
    expect(cancel()?.disabled).toBe(true);
    useScratchpadsStore().editCode(view?.ref ?? { source: 'personal', scratchpadId: '' }, 'sleep(60);');
    await click('code.toolbar.run');
    await until(() => cancel()?.disabled === false);
    expect((byTestId('code.toolbar.run') as HTMLButtonElement).disabled).toBe(true);
    await click('code.toolbar.cancel');
    await until(() => useRunsStore().current(view?.id ?? '')?.finished?.outcome === 'cancelled');
    expect(cancel()?.disabled).toBe(true);
  });

  it('asks before running in production, and Cancel leaves the tab idle with an info toast', async () => {
    app = await mountCode();
    const toasts = watchToasts(app);
    await openScratchpad(app, 'orders');
    await choose('code.target.environment.production');
    await click('code.toolbar.run');
    expect((await waitFor('projects.confirm')).textContent).toContain('Production');
    await click('projects.confirm.cancel');
    await until(() => toasts.length > 0);
    expect(toasts).toEqual([{ kind: 'info', title: 'The run was cancelled' }]);
    expect(useRunsStore().running(shownTab()?.id ?? '')).toBe(false);
    expect(useRunsStore().current(shownTab()?.id ?? '')).toBeNull();
  });
});

describe('the rollback toggle', () => {
  it('starts on in a protected environment, off elsewhere, and follows the chip', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await waitFor('code.toolbar.rollback');
    await settle(50);
    expect(rollbackOn()).toBe(false);
    await choose('code.target.environment.production');
    await until(() => rollbackOn());
    // Turned off by hand, it stays off until the chip changes.
    rollback()?.click();
    await until(() => !rollbackOn());
    await choose('code.target.environment.staging');
    await until(() => rollbackOn());
    await choose('code.target.environment.local');
    await until(() => !rollbackOn());
  });

  it('is off and disabled, with its note, for plain PHP', async () => {
    app = await mountCode();
    await openScratchpad(app, 'scratch');
    await until(
      () => rollback()?.hasAttribute('disabled') === true || rollback()?.dataset['disabled'] === '',
    );
    expect(rollbackOn()).toBe(false);
    expect(byTestId('code.toolbar.rollback.note')?.textContent).toContain('database changes only');
  });

  it("defaults on for a server environment even when the Project folder isn't the Laravel app", async () => {
    app = await mountCode();
    const other = otherWindow(app);
    // blog's folder isn't a Laravel app; its production runs on a Server, where the app is.
    const blog = await other.projects.create({ rootPath: '/Users/dev/Code/blog' });
    await other.projects.update({
      projectId: blog.id,
      patch: {
        environments: [
          { key: 'local', name: 'Local', tag: 'local' },
          { key: 'production', name: 'Production', tag: 'production' },
        ],
      },
    });
    await other.projects.writeFile({ projectId: blog.id });
    await other.code.environments.save({
      projectId: blog.id,
      environmentKey: 'production',
      settings: { target: 'server', path: '/var/www/blog' },
    });
    const sent = watchParams(app, 'code.run');
    app.shell.workspace.setActiveProject({ projectId: blog.id, environmentKey: 'local' });
    await settle(50);
    await showCode(app);
    await app.shell.commands.execute('code.newScratchpad');
    await waitFor('code.toolbar.rollback');
    // Locally, in a folder that isn't Laravel: plain PHP, nothing to roll back.
    await until(
      () => rollback()?.hasAttribute('disabled') === true || rollback()?.dataset['disabled'] === '',
    );
    await choose('code.target.environment.production');
    await until(() => rollbackOn());
    expect(rollback()?.hasAttribute('disabled')).toBe(false);
    // No Server is linked, so the run fails before it asks; what matters is what it sent.
    await click('code.toolbar.run');
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({ environmentKey: 'production', rollback: true });
  });

  it('forgets a choice when the chip moves away', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await choose('code.target.environment.production');
    await until(() => rollbackOn());
    rollback()?.click();
    await until(() => !rollbackOn());
    await choose('code.target.environment.local');
    await choose('code.target.environment.production');
    await until(() => rollbackOn());
  });

  it('sends rollback for a protected environment', async () => {
    app = await mountCode();
    const sent = watchParams(app, 'code.run');
    await openScratchpad(app, 'orders');
    await choose('code.target.environment.staging');
    await until(() => rollbackOn());
    await click('code.toolbar.run');
    await click('projects.confirm.run');
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({ environmentKey: 'staging', rollback: true });
  });
});

describe('Configure target…', () => {
  it("writes the environment's target into the project file", async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await choose('code.target.environment.staging');
    await choose('code.target.configure');
    const kind = (await waitFor('code.targetDialog.kind')) as HTMLSelectElement;
    kind.value = 'docker';
    kind.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(20);
    const service = (await waitFor('code.targetDialog.service')) as HTMLSelectElement;
    service.value = 'laravel.test';
    service.dispatchEvent(new Event('change', { bubbles: true }));
    const path = byTestId('code.targetDialog.path') as HTMLInputElement;
    path.value = '/var/www/html';
    path.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    await click('code.targetDialog.save');
    await until(() => byTestId('code.targetDialog') === null);
    const environments = await otherWindow(app).code.environments.list({ projectId: PROJECT_IDS.shop });
    expect(environments.find((e) => e.environmentKey === 'staging')?.settings).toEqual({
      target: 'docker',
      service: 'laravel.test',
      path: '/var/www/html',
    });
  });

  it('offers to write the project file first for a Project without one', async () => {
    app = await mountCode();
    const blog = await otherWindow(app).projects.create({ rootPath: '/Users/dev/Code/blog' });
    app.shell.workspace.setActiveProject({ projectId: blog.id, environmentKey: 'local' });
    await settle(50);
    await app.shell.commands.execute('code.newScratchpad');
    await waitFor('code.toolbar');
    await choose('code.target.configure');
    expect((await waitFor('code.targetDialog.noFile')).textContent).toContain('project file');
    expect((byTestId('code.targetDialog.save') as HTMLButtonElement).disabled).toBe(true);
    await click('code.targetDialog.writeFile');
    await until(() => byTestId('code.targetDialog.noFile') === null);
    const kind = (await waitFor('code.targetDialog.kind')) as HTMLSelectElement;
    kind.value = 'server';
    kind.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(20);
    const path = (await waitFor('code.targetDialog.path')) as HTMLInputElement;
    path.value = '/var/www/blog';
    path.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    await click('code.targetDialog.save');
    await until(() => byTestId('code.targetDialog') === null);
    expect((await otherWindow(app).projects.get({ projectId: blog.id })).fileState).toBe('ok');
    const environments = await otherWindow(app).code.environments.list({ projectId: blog.id });
    expect(environments[0]?.settings).toEqual({ target: 'server', path: '/var/www/blog' });
  });
});
