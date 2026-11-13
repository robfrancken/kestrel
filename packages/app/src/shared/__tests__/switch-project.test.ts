import { describe, expect, it, vi } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { switchProjectFirst } from '../composables/switch-project';

// UI design pass principle 9 (UI-19): something of another Project opens in that Project, so the window switches to it
// first and a toast says so.

type Ctx = Pick<FeatureContext, 'core' | 'commands' | 'toasts' | 'i18n'>;

function context(exists = true) {
  const execute = vi.fn(() => Promise.resolve());
  const show = vi.fn();
  const ctx = {
    commands: { exists: () => exists, execute },
    toasts: { show },
    i18n: { t: (key: string, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params ?? {})}` },
    core: { projects: { get: () => Promise.resolve({ id: 'p-blog', name: 'blog' }) } },
  } as unknown as Ctx;
  return { ctx, execute, show };
}

describe('switchProjectFirst', () => {
  it("switches to the item's Project, then names it in a toast", async () => {
    const { ctx, execute, show } = context();
    await switchProjectFirst(ctx, 'p-blog', 'acme/blog');
    expect(execute).toHaveBeenCalledWith('projects.switch', { projectId: 'p-blog' });
    expect(show).toHaveBeenCalledWith({
      kind: 'info',
      title: 'shell.projectSwitch.to {"project":"blog","what":"acme/blog"}',
    });
  });

  it('switches to No project for an item in no Project', async () => {
    const { ctx, execute, show } = context();
    await switchProjectFirst(ctx, null, 'acme/legacy');
    expect(execute).toHaveBeenCalledWith('projects.switch', { projectId: null });
    expect(show).toHaveBeenCalledWith({
      kind: 'info',
      title: 'shell.projectSwitch.none {"what":"acme/legacy"}',
    });
  });

  it('does nothing without Projects', async () => {
    const { ctx, execute, show } = context(false);
    await switchProjectFirst(ctx, 'p-blog', 'acme/blog');
    expect(execute).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
  });
});
