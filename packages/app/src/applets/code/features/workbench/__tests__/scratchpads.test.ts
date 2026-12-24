import { afterEach, describe, expect, it, vi } from 'vitest';

import { useScratchpadsStore } from '../stores/scratchpads';
import { mountCode, otherWindow, PROJECT_IDS, settle, until, watchToasts, type TestApp } from './helpers';

// Run-code C4 task 2: the scratchpads of the window's Project (or the global ones), kept current, and their changes.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const names = (): string[] => useScratchpadsStore().list.personal.map((pad) => pad.name);
const shared = (): string[] => useScratchpadsStore().list.shared.map((pad) => pad.fileName);
const byName = (name: string) => useScratchpadsStore().list.personal.find((pad) => pad.name === name);

describe('the scratchpads list', () => {
  it("lists the active Project's scratchpads, the global ones and the Project's shared files", async () => {
    app = await mountCode();
    await until(() => names().length === 3);
    expect(names()).toEqual(['users', 'orders', 'scratch']);
    expect(shared()).toEqual(['top-customers.php']);
  });

  it("gives Home's row the Project's scratchpads, its own and shared, without the global ones", async () => {
    app = await mountCode();
    await until(() => names().length === 3);
    expect(app.shell.home.tools.get('code')?.state()?.text).toBe('3 scratchpads');
  });

  it('lists only global scratchpads without a Project', async () => {
    app = await mountCode({ project: null });
    await until(() => names().length > 0);
    expect(names()).toEqual(['scratch']);
    expect(shared()).toEqual([]);
  });

  it('lists only global scratchpads with labs.projects off, whatever the window last had', async () => {
    app = await mountCode({ settings: { 'labs.projects': false } });
    await until(() => names().length > 0);
    await settle(50);
    expect(names()).toEqual(['scratch']);
  });

  it('refreshes when the active Project changes', async () => {
    app = await mountCode();
    await until(() => names().length === 3);
    app.shell.workspace.setActiveProject(null);
    await until(() => names().length === 1);
    expect(names()).toEqual(['scratch']);
  });

  it('refreshes when the window gets the focus back', async () => {
    app = await mountCode();
    await until(() => names().length === 3);
    await otherWindow(app).code.scratchpads.create({
      draft: { name: 'from elsewhere', code: '', projectId: null, environmentKey: null },
    });
    window.dispatchEvent(new Event('focus'));
    await until(() => names().includes('from elsewhere'));
  });
});

describe('changing scratchpads', () => {
  it('creates "Scratchpad N" in the active Project and environment, and refreshes', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    await until(() => names().length === 3);
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'staging' });
    const first = await store.create({});
    expect(first).toMatchObject({
      name: 'Scratchpad 1',
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      code: '',
    });
    const second = await store.create({ code: 'return 1;' });
    expect(second.name).toBe('Scratchpad 2');
    expect(names()).toContain('Scratchpad 2');
  });

  it('creates a global scratchpad without a Project', async () => {
    app = await mountCode({ project: null });
    const created = await useScratchpadsStore().create({});
    expect(created).toMatchObject({ projectId: null, environmentKey: null });
  });

  it('renames and removes through the core, and refreshes', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    await until(() => names().length === 3);
    const users = byName('users');
    await store.rename(users?.id ?? '', 'people');
    expect(names()).toContain('people');
    await store.remove(users?.id ?? '');
    expect(names()).not.toContain('people');
    await expect(otherWindow(app).code.scratchpads.get({ id: users?.id ?? '' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('Save to the Project folder as a file', () => {
  it('writes the file, lists it under Shared, and asks before overwriting it', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const toasts = watchToasts(app);
    await until(() => names().length === 3);
    const users = byName('users');
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm');
    await store.saveToRepository(users?.id ?? '');
    expect(confirm).not.toHaveBeenCalled();
    expect(shared()).toContain('users.php');
    expect(toasts.at(-1)?.kind).toBe('success');

    await otherWindow(app).code.scratchpads.update({ id: users?.id ?? '', patch: { code: 'return 3;' } });
    confirm.mockResolvedValueOnce(true);
    await store.saveToRepository(users?.id ?? '');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ destructive: true });
    // The file opens with `<?php` (hunt 7 C3), so the shared copy reads back with it.
    await until(() => useScratchpadsStore().list.shared.some((pad) => pad.code === '<?php\n\nreturn 3;'));
  });

  it('leaves the file alone when overwriting is declined, without an error', async () => {
    app = await mountCode();
    const store = useScratchpadsStore();
    const toasts = watchToasts(app);
    await until(() => names().length === 3);
    const users = byName('users');
    await store.saveToRepository(users?.id ?? '');
    await otherWindow(app).code.scratchpads.update({ id: users?.id ?? '', patch: { code: 'return 3;' } });
    vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    await store.saveToRepository(users?.id ?? '');
    await store.refresh();
    expect(store.list.shared.find((pad) => pad.fileName === 'users.php')?.code).toBe(
      '<?php\n\nUser::latest()->first();',
    );
    expect(toasts.filter((toast) => toast.kind === 'error')).toEqual([]);
  });
});
