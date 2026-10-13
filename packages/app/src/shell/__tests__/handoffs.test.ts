import { afterEach, describe, expect, it } from 'vitest';

import databaseApplet from '../../applets/database/applet';
import { defineFeature, type HandoffArgs } from '../types';
import { labsApplet, labsCatalog, labsFeature } from './fixtures/labs';
import { mountTestApp, type TestApp } from './harness';

// Suite integration §5.5, I4 task 4, Review Focus 5: hand-off commands between applets.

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
    app = await mountWithLabs();
    const ids = (target: Parameters<typeof app.shell.commands.handoffsFor>[0]) =>
      app?.shell.commands.handoffsFor(target).map((c) => c.id);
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
    const args = { projectId: 'p1', environmentKey: 'production', targetId: 't1' };
    await app.shell.featureContext.commands.execute('labs.openThing', args);
    expect(received).toEqual([args]);
    // A suite-wide feature's hand-off: the applet its id starts with comes on screen.
    expect(app.shell.workspace.activeApplet).toBe('labs');
  });

  it('the database applet hands off a linked connection', async () => {
    const connections = (await import('../../applets/database/features/connections/feature')).default;
    app = await mountTestApp({ features: [{ applet: 'database', feature: connections }] });
    expect(
      app.shell.commands.handoffsFor({ applet: 'database', kind: 'connection' }).map((c) => c.id),
    ).toEqual(['database.openEnvironmentConnection']);
  });
});
