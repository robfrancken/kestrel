import { afterEach, describe, expect, it, vi } from 'vitest';

import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import { click, mountCode, PROJECT_IDS, until, waitFor, type TestApp } from './helpers';

// Run-code C4 task 6 (suite integration §5.5, suite principles §5.1): the Project overview's hand-offs into the code
// applet — Open on a scratchpad link, "New scratchpad" on an environment — and code.newScratchpad as a link.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const idOf = (name: string): string =>
  useScratchpadsStore().list.personal.find((pad) => pad.name === name)?.id ?? '';

async function overview(): Promise<void> {
  await app?.shell.commands.execute('projects.showOverview', { projectId: PROJECT_IDS.shop });
  await waitFor('projects.overview.environment.production');
}

describe('hand-offs from the Project overview', () => {
  it('opens a scratchpad linked to an environment in the code applet, running there', async () => {
    app = await mountCode();
    await until(() => idOf('orders') !== '');
    await overview();
    await click(`projects.overview.open.${idOf('orders')}`);
    await until(() => useWorkbenchTabsStore().active?.title === 'orders');
    expect(app.shell.workspace.activeApplet).toBe('code');
    expect(useWorkbenchTabsStore().active?.target).toEqual({
      kind: 'environment',
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
    });
    expect(await waitFor('code.toolbar')).not.toBeNull();
  });

  it('starts a new scratchpad in an environment', async () => {
    app = await mountCode();
    await overview();
    await click('projects.overview.envHandoff.code.newScratchpad.staging');
    await until(() => useWorkbenchTabsStore().active?.title === 'Scratchpad 1');
    expect(app.shell.workspace.activeApplet).toBe('code');
    const tab = useWorkbenchTabsStore().active;
    expect(tab?.target).toEqual({
      kind: 'environment',
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
    });
    const created = await app.mock
      .createClient()
      .code.scratchpads.get({ id: tab?.ref.source === 'personal' ? tab.ref.scratchpadId : '' });
    expect(created).toMatchObject({ projectId: PROJECT_IDS.shop, environmentKey: 'staging', code: '' });
  });
});

describe('code.newScratchpad as a hand-off', () => {
  it('prefills the code and name, and a dry run turns rollback on', async () => {
    app = await mountCode();
    await app.shell.commands.execute('code.newScratchpad', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      payload: { code: 'return 42;', name: 'fix orders', level: 'dryRun' },
    });
    await until(() => useWorkbenchTabsStore().active?.title === 'fix orders');
    await waitFor('code.toolbar.rollback');
    await until(() => byRollback() === 'true');
    const tab = useWorkbenchTabsStore().active;
    expect(useScratchpadsStore().text(tab?.ref ?? { source: 'personal', scratchpadId: '' })).toBe(
      'return 42;',
    );
  });

  it('refuses arguments that do not fit the catalogue', async () => {
    app = await mountCode();
    await expect(
      app.shell.commands.execute('code.newScratchpad', { payload: { level: 'everything' } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('describes itself for the link sheet', async () => {
    app = await mountCode();
    const handoff = app.shell.registry.commands.get('code.newScratchpad')?.handoff;
    expect(handoff?.describe?.({}, (key) => key)).toBe('code.handoff.describe');
    expect(handoff?.describe?.({ code: 'return 1;' }, (key) => key)).toBe('code.handoff.describeWithCode');
  });
});

const byRollback = (): string | null =>
  document.querySelector('[data-testid="code.toolbar.rollback"]')?.getAttribute('aria-checked') ?? null;
