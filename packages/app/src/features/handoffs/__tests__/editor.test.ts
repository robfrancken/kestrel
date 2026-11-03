import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountTestApp, settle, type TestApp } from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import type { ToastService } from '#app/shell/types';

vi.setConfig({ testTimeout: 30_000 });

// shell.openInEditor (suite principles §5.3): opens a file with the user's editor command through the core; without one
// set, a toast offers the setting. It is never on the link allowlist.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

type Toast = Parameters<ToastService['show']>[0];

async function mount(): Promise<{ app: TestApp; toasts: Toast[] }> {
  const mounted = await mountTestApp({
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
    scenario: 'projects',
  });
  await settle();
  const toasts: Toast[] = [];
  mounted.shell.toasts.show = (toast) => void toasts.push(toast);
  return { app: mounted, toasts };
}

describe('shell.openInEditor', () => {
  it('asks the core to open the file, with the Project the envelope names', async () => {
    const mounted = await mount();
    app = mounted.app;
    await app.shell.core.client.settings.set({ key: 'shell.editorCommand', value: 'code -g {path}:{line}' });
    await app.shell.commands.execute('shell.openInEditor', {
      projectId: '0191f0a0-0000-7000-8000-00000000b001',
      payload: { path: 'app/User.php', line: 7 },
    });
    expect(app.mock.state.editorCalls).toEqual([
      { path: '/Users/dev/Code/shop/app/User.php', line: 7, column: 1 },
    ]);
    expect(mounted.toasts).toEqual([]);
  });

  it('offers the setting when no editor command is set', async () => {
    const mounted = await mount();
    app = mounted.app;
    const { commands } = app.shell;
    const execute = vi.spyOn(commands, 'execute');
    await app.shell.commands.execute('shell.openInEditor', { payload: { path: '/tmp/a.php' } });
    expect(mounted.toasts).toHaveLength(1);
    const [toast] = mounted.toasts;
    expect(toast?.title).toBe('No editor command is set');
    toast?.action?.run();
    expect(execute).toHaveBeenLastCalledWith('settings.open', { section: 'general' });
  });

  it('names the file when the editor fails to open it', async () => {
    const mounted = await mount();
    app = mounted.app;
    await app.shell.core.client.settings.set({ key: 'shell.editorCommand', value: 'code -g {path}:{line}' });
    // A relative path without a Project can't be mapped to a file, so the core refuses it.
    await app.shell.commands.execute('shell.openInEditor', { payload: { path: 'app/Models/User.php' } });
    expect(mounted.toasts.map((toast) => toast.title)).toEqual([
      "User.php couldn't be opened in your editor",
    ]);
  });

  it("isn't in the palette and never opens from a link", async () => {
    const mounted = await mount();
    app = mounted.app;
    expect(app.shell.commands.paletteCommands().map((c) => c.id)).not.toContain('shell.openInEditor');
    await expect(
      app.shell.featureContext.links.format('shell.openInEditor', { payload: { path: '/tmp/a.php' } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
