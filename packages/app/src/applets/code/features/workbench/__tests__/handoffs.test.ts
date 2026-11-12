import { afterEach, describe, expect, it, vi } from 'vitest';

import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  click,
  mountCode,
  openMenu,
  PROJECT_IDS,
  settle,
  shownLevel,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// Run-code C4 task 6 (suite integration §5.5, suite principles §5.1): the Project page's hand-offs into the code
// applet — Open on a scratchpad link, "New scratchpad" in an environment's ··· menu — and code.newScratchpad as a link.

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
    await openMenu('projects.overview.environment.staging.more');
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
  it('prefills the code and name, and starts at the level it asks for', async () => {
    app = await mountCode();
    await app.shell.commands.execute('code.newScratchpad', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      payload: { code: 'return 42;', name: 'fix orders', level: 'dryRun' },
    });
    await until(() => useWorkbenchTabsStore().active?.title === 'fix orders');
    await waitFor('code.level.group');
    await until(() => shownLevel() === 'dryRun');
    const tab = useWorkbenchTabsStore().active;
    expect(useScratchpadsStore().text(tab?.ref ?? { source: 'personal', scratchpadId: '' })).toBe(
      'return 42;',
    );
  });

  it("ignores a level less safe than the target's default: a link can't preset Write on production", async () => {
    app = await mountCode();
    for (const [environmentKey, level, shown] of [
      ['production', 'write', 'readOnly'],
      ['production', 'dryRun', 'readOnly'],
      ['production', 'readOnly', 'readOnly'],
      ['local', 'readOnly', 'readOnly'],
      ['local', 'dryRun', 'dryRun'],
    ] as const) {
      const name = `${environmentKey} ${level}`;
      await app.shell.commands.execute('code.newScratchpad', {
        projectId: PROJECT_IDS.shop,
        environmentKey,
        payload: { name, level },
      });
      await until(() => useWorkbenchTabsStore().active?.title === name);
      await waitFor('code.level.group');
      await until(() => shownLevel() === shown);
      await settle(50);
      expect(shownLevel(), name).toBe(shown);
    }
  });

  // Local sites design §6.3: a branch site's "Tinker here" sends its id; the scratchpad keeps the site's Project, but
  // runs in the site, and the chip says so with the scratchpad's name.
  it("runs in the site its payload names, and Run sends the site's id", async () => {
    app = await mountCode();
    const sent = watchParams(app, 'code.run');
    await app.shell.commands.execute('code.newScratchpad', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      payload: { name: 'Tinker: feature-x', siteId: 'site-7', code: 'return 1;' },
    });
    await until(() => useWorkbenchTabsStore().active?.title === 'Tinker: feature-x');
    const tab = useWorkbenchTabsStore().active;
    expect(tab?.target).toEqual({ kind: 'site', siteId: 'site-7' });
    const chip = await waitFor('code.target.trigger');
    expect(chip?.textContent).toContain('Site');
    expect(chip?.getAttribute('aria-label')).toContain('Tinker: feature-x');
    await app.shell.commands.execute('code.run');
    await until(() => sent.length > 0);
    expect(sent[0]).toMatchObject({ target: { kind: 'site', siteId: 'site-7' } });
    expect(sent[0]).not.toHaveProperty('environmentKey');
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
