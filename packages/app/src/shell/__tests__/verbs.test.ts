import { CONNECTION_IDS, PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { Rocket } from '@lucide/vue';

import databaseApplet from '#app/applets/database/applet';
import { rankVerbs } from '#app/services/commands';
import { defineApplet, defineFeature, type CommandDefinition } from '../types';
import { byTestId, mountTestApp, settle, waitFor, type TestApp } from './harness';

// Suite principles §5.4 and F4 task 9: with a Project active, the palette offers verbs scoped to its environment, ranked
// by how well the query matches their phrase; a verb whose link is missing offers the link step instead. Without a
// Project, or with labs.projects off, the palette is as before.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const ran: { id: string; args: unknown }[] = [];
const command = (id: string, extra: Partial<CommandDefinition<unknown>>): CommandDefinition<unknown> => ({
  id,
  title: 'verbs.title',
  run: (args) => void ran.push({ id, args }),
  ...extra,
});

/** Verbs as the database applet and later applets register them. */
const verbs = defineFeature({
  id: 'verbs',
  commands: [
    command('database.connectHere', {
      handoff: { kinds: [{ applet: 'database', kind: 'connection' }] },
      verb: { phrase: 'verbs.connect', needs: { applet: 'database', kind: 'connection' } },
    }),
    command('database.openThing', {
      handoff: { kinds: [{ applet: 'database', kind: 'connection' }] },
      verb: {
        phrase: 'verbs.open',
        needs: { applet: 'database', kind: 'connection' },
        argument: { placeholder: 'verbs.name' },
      },
    }),
    command('database.deployHere', {
      handoff: { kinds: 'environment' },
      verb: { phrase: 'verbs.deploy', needs: { applet: 'deploy', kind: 'site' } },
    }),
    // The code applet isn't here: its verb never shows.
    command('code.tinkerHere', { handoff: { kinds: 'environment' }, verb: { phrase: 'verbs.tinker' } }),
  ],
});
const catalog = {
  verbs: {
    title: 'A verb',
    connect: 'connect',
    open: 'open',
    deploy: 'deploy',
    tinker: 'tinker here',
    ship: 'ship',
    name: 'name',
  },
};

async function mount(options: { flag?: boolean; project?: boolean } = {}): Promise<TestApp> {
  const mounted = await mountTestApp({
    applets: [databaseApplet],
    features: [verbs],
    catalogs: [catalog],
    scenario: 'projects',
    settings: { 'labs.projects': options.flag ?? true },
  });
  if (options.project ?? true)
    mounted.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'staging' });
  return mounted;
}

async function openPalette(target: TestApp, query = ''): Promise<void> {
  target.shell.palette.value = true;
  await settle();
  const input = (await waitFor('shell.palette.input')) as HTMLInputElement;
  input.value = query;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(20);
}

describe('rankVerbs', () => {
  const t = (key: string) => catalog.verbs[key.slice('verbs.'.length) as keyof typeof catalog.verbs] ?? key;
  const defs = verbs.commands ?? [];

  it('lists every verb by phrase for an empty query', () => {
    expect(rankVerbs(defs, '', t).map((v) => v.phrase)).toEqual(['connect', 'deploy', 'open', 'tinker here']);
  });

  it('ranks by how well the query matches the phrase, and takes the rest as the argument', () => {
    expect(rankVerbs(defs, 'con', t).map((v) => v.phrase)[0]).toBe('connect');
    const ranked = rankVerbs(defs, 'open users', t);
    expect(ranked.map((v) => [v.command.id, v.phrase, v.argument])).toEqual([
      ['database.openThing', 'open', 'users'],
    ]);
    // A verb without an argument never takes one.
    expect(rankVerbs(defs, 'connect users', t)).toEqual([]);
  });
});

// The guide check of 2026-11-19: ⇧⌘D is row detail's in the database applet and Deploy's in the deploy applet. A
// command runs from the keys only in its own applet, so a verb shows its shortcut only where the keys run it.
const deployApplet = defineApplet({ id: 'deploy', title: 'verbs.title', icon: Rocket, order: 5 });
const deployVerbs = defineFeature({
  id: 'deploy-verbs',
  commands: [
    command('deploy.shipHere', {
      handoff: { kinds: 'environment' },
      verb: { phrase: 'verbs.ship' },
      keybinding: { key: 'Mod+Shift+D' },
    }),
  ],
});

describe("a verb's shortcut in the palette", () => {
  it('shows only in the applet where the keys run it', async () => {
    app = await mountTestApp({
      applets: [databaseApplet, deployApplet],
      features: [verbs, { feature: deployVerbs, applet: 'deploy' }],
      catalogs: [catalog],
      scenario: 'projects',
      settings: { 'labs.projects': true },
    });
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'staging' });
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await openPalette(app, 'ship');
    expect((await waitFor('shell.palette.verb.deploy.shipHere')).querySelector('kbd')).toBeNull();
    app.shell.palette.value = false;
    await app.shell.commands.execute('app.switchApplet', { appletId: 'deploy' });
    await openPalette(app, 'ship');
    expect((await waitFor('shell.palette.verb.deploy.shipHere')).querySelector('kbd')).not.toBeNull();
  });
});

describe('palette verbs', () => {
  it("shows the scope and the Project's verbs first, without absent applets' verbs", async () => {
    app = await mount();
    await openPalette(app);
    expect((await waitFor('shell.palette.scope')).textContent).toContain('shop · Staging');
    const ids = [...document.querySelectorAll('[data-testid^="shell.palette."]')].map((el) =>
      el.getAttribute('data-testid'),
    );
    const verbIds = ids.filter((id) => id?.startsWith('shell.palette.verb.'));
    expect(verbIds).toEqual(
      expect.arrayContaining([
        'shell.palette.verb.database.connectHere',
        'shell.palette.verb.database.openThing',
      ]),
    );
    expect(verbIds).not.toContain('shell.palette.verb.code.tinkerHere');
    // A verb acts in this window's Project: no "Switches Project" badge (its entry once lacked `elsewhere`).
    expect(byTestId('shell.palette.verb.database.connectHere')?.textContent).not.toContain(
      'Switches Project',
    );
    // The v2 palette (UI-33) lists Go to first, then Actions: the Project's verbs lead Actions, before its commands.
    const actions = byTestId('shell.palette.verb.database.connectHere')?.closest('[role="group"]');
    expect(actions?.getAttribute('aria-label')).toBe('Actions');
    const inActions = [...(actions?.querySelectorAll('[data-testid^="shell.palette."]') ?? [])].map((el) =>
      el.getAttribute('data-testid'),
    );
    const firstCommand = inActions.findIndex((id) => id?.startsWith('shell.palette.item.'));
    expect(inActions.indexOf('shell.palette.verb.database.connectHere')).toBeLessThan(
      firstCommand === -1 ? Infinity : firstCommand,
    );
  });

  it('runs a verb with the envelope and its argument', async () => {
    ran.length = 0;
    app = await mount();
    await openPalette(app, 'open users');
    (await waitFor('shell.palette.verb.database.openThing')).click();
    await settle();
    expect(ran).toEqual([
      {
        id: 'database.openThing',
        args: { projectId: PROJECT_IDS.shop, environmentKey: 'staging', payload: {}, query: 'users' },
      },
    ]);
  });

  it("offers the link step for a verb whose link the environment doesn't have", async () => {
    ran.length = 0;
    app = await mount();
    await openPalette(app, 'deploy');
    const step = await waitFor('shell.palette.linkStep.database.deployHere');
    expect(step.textContent).toContain('shop · Staging');
    expect(byTestId('shell.palette.verb.database.deployHere')).toBeNull();
    const calls: { id: string; args: unknown }[] = [];
    const execute = app.shell.commands.execute.bind(app.shell.commands);
    app.shell.commands.execute = (id, args) => {
      calls.push({ id, args });
      return id === 'projects.showOverview' ? Promise.resolve() : execute(id, args);
    };
    step.click();
    await settle();
    expect(calls).toEqual([
      { id: 'projects.showOverview', args: { projectId: PROJECT_IDS.shop, environmentKey: 'staging' } },
    ]);
    expect(ran).toEqual([]);
  });

  it('is unchanged without a Project or with labs.projects off', async () => {
    app = await mount({ project: false });
    await openPalette(app);
    expect(byTestId('shell.palette.scope')).toBeNull();
    expect(document.querySelector('[data-testid^="shell.palette.verb."]')).toBeNull();
    app.unmount();
    app = await mount({ flag: false });
    await openPalette(app);
    expect(byTestId('shell.palette.scope')).toBeNull();
    expect(document.querySelector('[data-testid^="shell.palette.verb."]')).toBeNull();
    // The linked connection is still what the verbs would use.
    expect(CONNECTION_IDS.stagingShop).toBeTruthy();
  });
});
