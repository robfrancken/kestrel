import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { inProjectScope, useProjectScope } from '../composables/project-scope';

// UI design pass principle 9 (UI-19): a Project is a workspace. With one open, an applet lists only that Project's
// things; with No project, only what belongs to no Project; with the Projects lab off, everything.

describe('project scope', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('is everything with the Projects lab off, whatever the window holds', () => {
    const settings = useSettingsStore();
    settings.settings = { ...settings.settings, 'labs.projects': false };
    useWorkspaceStore().activeProject = { projectId: 'p-shop', environmentKey: 'local' };
    const scope = useProjectScope();
    expect(scope.value).toEqual({ kind: 'all' });
    expect(inProjectScope(scope.value, [])).toBe(true);
    expect(inProjectScope(scope.value, ['p-blog'])).toBe(true);
  });

  it("is the window's Project with the lab on, and No project without one", () => {
    const workspace = useWorkspaceStore();
    const scope = useProjectScope();
    expect(scope.value).toEqual({ kind: 'none' });
    workspace.activeProject = { projectId: 'p-shop', environmentKey: 'local' };
    expect(scope.value).toEqual({ kind: 'project', projectId: 'p-shop' });
  });

  it('keeps an item linked to several Projects in each of them, and one linked to none only in No project', () => {
    const shop = { kind: 'project', projectId: 'p-shop' } as const;
    const none = { kind: 'none' } as const;
    expect(inProjectScope(shop, ['p-blog', 'p-shop'])).toBe(true);
    expect(inProjectScope(shop, ['p-blog'])).toBe(false);
    expect(inProjectScope(shop, [])).toBe(false);
    expect(inProjectScope(none, [])).toBe(true);
    expect(inProjectScope(none, ['p-shop'])).toBe(false);
  });
});
