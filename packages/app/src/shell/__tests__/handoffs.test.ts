import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import databaseApplet from '#app/applets/database/applet';
import { buildRegistry } from '../registry';
import { defineFeature, type CommandDefinition, type HandoffArgs } from '../types';
import { labsApplet, labsCatalog, labsFeature } from './fixtures/labs';
import { mountTestApp, type TestApp } from './harness';

// Suite integration §5.5, I4 task 4, Review Focus 5: hand-off commands between applets. Suite principles §5.1 and F4:
// a command in HANDOFF_CATALOGUE runs only with an envelope that fits its payload schema.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const received: HandoffArgs[] = [];

/** Suite-wide test feature holding hand-offs, as if a later applet's features registered them. */
const handoffs = defineFeature({
  id: 'handoffs',
  commands: [
    {
      id: 'labs.openThing',
      title: 'labs.run',
      handoff: { kinds: [{ applet: 'labs', kind: 'thing' }] },
      run: (args) => void received.push(args as HandoffArgs),
    },
    {
      // The code applet isn't here, so this never shows.
      id: 'code.openScratchpad',
      title: 'labs.run',
      handoff: { kinds: [{ applet: 'labs', kind: 'thing' }] },
      run: () => undefined,
    },
    {
      id: 'labs.environmentWide',
      title: 'labs.everywhere',
      handoff: { kinds: 'environment' },
      run: () => undefined,
    },
  ],
});

const mountWithLabs = () =>
  mountTestApp({
    applets: [databaseApplet, labsApplet],
    features: [labsFeature, handoffs],
    catalogs: [labsCatalog],
  });

describe('hand-offs', () => {
  it('lists the ones for a link kind whose applet is present, and never one whose applet is missing', async () => {
    const mounted = await mountWithLabs();
    app = mounted;
    const ids = (target: Parameters<typeof mounted.shell.commands.handoffsFor>[0]) =>
      mounted.shell.commands.handoffsFor(target).map((c) => c.id);
    expect(ids({ applet: 'labs', kind: 'thing' })).toEqual(['labs.openThing']);
    expect(ids({ applet: 'labs', kind: 'other' })).toEqual([]);
    expect(ids('environment')).toEqual(['labs.environmentWide']);
    expect(app.shell.commands.enabled('code.openScratchpad')).toBe(false);
    expect(app.shell.commands.paletteCommands().map((c) => c.id)).not.toContain('code.openScratchpad');
  });

  it('running one from another applet switches to its applet and passes the arguments', async () => {
    received.length = 0;
    app = await mountWithLabs();
    expect(app.shell.workspace.activeApplet).toBe('database');
    const args = { projectId: 'p1', environmentKey: 'production', targetId: 't1', payload: {} };
    await app.shell.featureContext.commands.execute('labs.openThing', args);
    expect(received).toEqual([args]);
    // A suite-wide feature's hand-off: the applet its id starts with comes on screen.
    expect(app.shell.workspace.activeApplet).toBe('labs');
  });

  it('brings its applet out from under Home even when it is the active one', async () => {
    received.length = 0;
    app = await mountWithLabs();
    app.shell.workspace.setActiveApplet('labs');
    app.shell.workspace.home = true;
    await app.shell.featureContext.commands.execute('labs.openThing', {
      projectId: 'p1',
      environmentKey: 'production',
      targetId: 't1',
      payload: {},
    });
    expect(received).toHaveLength(1);
    expect(app.shell.workspace.activeApplet).toBe('labs');
    expect(app.shell.workspace.home).toBe(false);
  });
});

const timelineRuns: unknown[] = [];

/** Registers a catalogue command (shell.openTimeline's payload: { filter? }), as the projects feature does. */
const catalogued = (command: Partial<CommandDefinition<unknown>> = {}) =>
  defineFeature({
    id: 'catalogued',
    commands: [
      {
        id: 'shell.openTimeline',
        title: 'labs.run',
        handoff: { kinds: 'environment', describe: () => 'The timeline' },
        run: (args) => void timelineRuns.push(args),
        ...command,
      },
    ],
  });

describe('hand-offs bound to the catalogue', () => {
  it('runs a catalogue command with its validated envelope, and an empty one without arguments', async () => {
    timelineRuns.length = 0;
    app = await mountTestApp({ features: [catalogued()] });
    const envelope = {
      projectId: 'p1',
      environmentKey: 'production',
      payload: { filter: { kind: 'approval' } },
    };
    await app.shell.featureContext.commands.execute('shell.openTimeline', envelope);
    await app.shell.featureContext.commands.execute('shell.openTimeline');
    expect(timelineRuns).toEqual([envelope, { payload: {} }]);
  });

  it.each([
    ['an unknown payload key', { payload: { bogus: true } }],
    ['an unknown envelope key', { payload: {}, query: 'x' }],
    ['a bad filter', { payload: { filter: { kind: 'nope' } } }],
    ['a bad environment key', { environmentKey: 'Not A Key', payload: {} }],
    ['no payload', { projectId: 'p1' }],
  ])('rejects %s with INVALID_INPUT and runs nothing', async (_what, args) => {
    timelineRuns.length = 0;
    app = await mountTestApp({ features: [catalogued()] });
    await expect(app.shell.featureContext.commands.execute('shell.openTimeline', args)).rejects.toMatchObject(
      {
        code: 'INVALID_INPUT',
      },
    );
    expect(timelineRuns).toEqual([]);
  });

  it("a shell hand-off belongs to the whole suite: it's enabled, in the palette and listed for its kinds", async () => {
    app = await mountTestApp({ features: [catalogued()] });
    expect(app.shell.commands.enabled('shell.openTimeline')).toBe(true);
    expect(app.shell.commands.paletteCommands().map((c) => c.id)).toContain('shell.openTimeline');
    expect(app.shell.commands.handoffsFor('environment').map((c) => c.id)).toEqual(['shell.openTimeline']);
  });

  it('refuses to register a catalogue command without a hand-off, or a linkable one without describe', () => {
    const build = (command: Partial<CommandDefinition<unknown>>) => () =>
      buildRegistry([catalogued(command)], []);
    expect(build({ handoff: undefined })).toThrow(expect.objectContaining({ code: 'INTERNAL' }));
    expect(build({ handoff: { kinds: 'environment' } })).toThrow(
      expect.objectContaining({ code: 'INTERNAL' }),
    );
    expect(build({})).not.toThrow();
  });
});

// A link's Open runs its first hand-off, so a target's own applet's come first, whatever order the features registered
// them in (B7: the database applet's "from .env" acts on a site, after the sites applet's own).
describe('the hand-offs for a link', () => {
  it('lists the target’s own applet’s first, then the others’, each in the order registered', async () => {
    const acting = defineFeature({
      id: 'acting',
      commands: [
        {
          id: 'database.fromThing',
          title: 'labs.run',
          handoff: { kinds: [{ applet: 'labs', kind: 'thing' }] },
          run: () => undefined,
        },
        {
          id: 'labs.openThing',
          title: 'labs.run',
          handoff: { kinds: [{ applet: 'labs', kind: 'thing' }] },
          run: () => undefined,
        },
        {
          id: 'labs.editThing',
          title: 'labs.run',
          handoff: { kinds: [{ applet: 'labs', kind: 'thing' }] },
          run: () => undefined,
        },
      ],
    });
    app = await mountTestApp({
      applets: [databaseApplet, labsApplet],
      features: [labsFeature, acting],
      catalogs: [labsCatalog],
    });
    expect(app.shell.commands.handoffsFor({ applet: 'labs', kind: 'thing' }).map((c) => c.id)).toEqual([
      'labs.openThing',
      'labs.editThing',
      'database.fromThing',
    ]);
  });
});

// UI design pass principle 9 (UI-19): a Project is a workspace, so a hand-off for another Project's thing switches the
// window to that Project first, whoever ran it (a link, Search, another applet); one for the window's own Project, or
// with the Projects lab off, just runs. The Project is where the thing lives: its applet's answer when it has one, else
// the envelope's; one that isn't there leaves the window where it is.
describe('a hand-off for another Project', () => {
  const order: string[] = [];
  /** What labs.openWhere's applet says about where its thing lives. */
  let where: () => Promise<string | null | undefined> = () => Promise.resolve(undefined);
  const switching = defineFeature({
    id: 'switching',
    commands: [
      {
        id: 'projects.switch',
        title: 'labs.run',
        palette: false,
        run: (args) => void order.push(`switch:${String((args as { projectId: string | null }).projectId)}`),
      },
      {
        id: 'labs.openThing',
        title: 'labs.run',
        handoff: { kinds: [{ applet: 'labs', kind: 'thing' }] },
        run: (args) => void order.push(`run:${(args as HandoffArgs).projectId}`),
      },
      {
        id: 'labs.openWhere',
        title: 'labs.run',
        handoff: { kinds: [{ applet: 'labs', kind: 'thing' }], projectOf: () => where() },
        run: (args) => void order.push(`run:${(args as HandoffArgs).projectId}`),
      },
    ],
  });
  const envelope = (projectId: string) => ({
    projectId,
    environmentKey: 'local',
    targetId: 't1',
    payload: {},
  });
  const mountSwitching = (settings: { 'labs.projects'?: boolean } = {}) =>
    mountTestApp({
      applets: [databaseApplet, labsApplet],
      features: [labsFeature, switching],
      catalogs: [labsCatalog],
      scenario: 'projects',
      settings,
    });

  it('switches the window to it first, then runs', async () => {
    order.length = 0;
    app = await mountSwitching();
    await app.shell.featureContext.commands.execute('labs.openThing', envelope(PROJECT_IDS.shop));
    expect(order).toEqual([`switch:${PROJECT_IDS.shop}`, `run:${PROJECT_IDS.shop}`]);
  });

  it('just runs for the window’s own Project, or with the Projects lab off', async () => {
    order.length = 0;
    app = await mountSwitching();
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    await app.shell.featureContext.commands.execute('labs.openThing', envelope(PROJECT_IDS.shop));
    expect(order).toEqual([`run:${PROJECT_IDS.shop}`]);
    app.unmount();

    order.length = 0;
    app = await mountSwitching({ 'labs.projects': false });
    await app.shell.featureContext.commands.execute('labs.openThing', envelope(PROJECT_IDS.broken));
    expect(order).toEqual([`run:${PROJECT_IDS.broken}`]);
  });

  it('stays, and says nothing, for a Project that isn’t there', async () => {
    order.length = 0;
    app = await mountSwitching();
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    const toast = vi.spyOn(app.shell.toasts, 'show');
    await app.shell.featureContext.commands.execute('labs.openThing', envelope('gone'));
    expect(order).toEqual(['run:gone']);
    expect(app.shell.workspace.activeProject?.projectId).toBe(PROJECT_IDS.shop);
    expect(toast).not.toHaveBeenCalled();
  });

  it('goes where the applet says its thing lives, No project among them, else by the envelope', async () => {
    order.length = 0;
    app = await mountSwitching();
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    where = () => Promise.resolve(null);
    await app.shell.featureContext.commands.execute('labs.openWhere', envelope(PROJECT_IDS.shop));
    expect(order).toEqual(['switch:null', `run:${PROJECT_IDS.shop}`]);

    // An applet that can't tell leaves it to the envelope.
    order.length = 0;
    where = () => Promise.reject(new Error('NOT_FOUND'));
    await app.shell.featureContext.commands.execute('labs.openWhere', envelope(PROJECT_IDS.broken));
    expect(order).toEqual([`switch:${PROJECT_IDS.broken}`, `run:${PROJECT_IDS.broken}`]);
    where = () => Promise.resolve(undefined);
  });
});
