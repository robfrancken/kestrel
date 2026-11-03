import { appletFullTitle, appletTitle, brand } from '@suite/brand';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import databaseApplet from '#app/applets/database/applet';
import { createShellI18n } from '#app/i18n';
import { discoverFeatureLocales } from '../registry';
import { fixtureCatalog, fixtureFeature } from './fixtures/everything';
import { labsApplet, labsCatalog, labsFeature, labsRuns } from './fixtures/labs';
import {
  byTestId,
  CONNECTION_IDS,
  memoryStorage,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from './harness';

// Applets (spec 03 §4.1, §7.1; suite foundation design §7): the switcher, command scoping and per-applet layout.

let app: TestApp | null = null;
beforeEach(() => {
  labsRuns.length = 0;
});
afterEach(() => {
  app?.unmount();
  app = null;
});

const key = (k: string, extra: Partial<KeyboardEventInit> & { code?: string } = {}): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
};
// Mod is Ctrl in happy-dom (its user agent isn't a Mac).
const ctrlAlt = (k: string, code: string): void => key(k, { code, ctrlKey: true, altKey: true });

/** Mounts the app with a second applet and leaves Home for the applet it opened on. */
const withLabs = async (storage = memoryStorage()): Promise<TestApp> => {
  const mounted = await mountTestApp({
    storage,
    applets: [databaseApplet, labsApplet],
    features: [fixtureFeature, labsFeature],
    catalogs: [fixtureCatalog, labsCatalog],
  });
  mounted.shell.workspace.home = false;
  await settle();
  return mounted;
};

// Mounts the database applet alone: discovery also finds the code applet.
const databaseOnly = (): Promise<TestApp> => mountTestApp({ applets: [databaseApplet] });

describe('with only the database applet', () => {
  // The rail is always shown, so the mark is (design-language design §7 item 11, maintainer 2026-10-15).
  it('shows the rail with its one applet active off Home, and runs everything as the database applet', async () => {
    app = await databaseOnly();
    app.shell.workspace.home = false;
    await settle();
    expect(app.shell.registry.applets.map((a) => a.id)).toEqual(['database']);
    expect(byTestId('shell.switcher')).not.toBeNull();
    expect(byTestId('shell.rail.mark')).not.toBeNull();
    expect(byTestId('shell.switcher.database')?.getAttribute('aria-current')).toBe('page');
    expect(byTestId('shell.applet.database')).not.toBeNull();
    expect(app.shell.context.get('applet.id')).toBe('database');
  });

  it('keeps ⌥⌘1–9 inert once off Home', async () => {
    app = await databaseOnly();
    // From Home, ⌥⌘1 goes to the applet (home design H4); there, it has nowhere else to go.
    ctrlAlt('1', 'Digit1');
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('database');
    expect(app.shell.commands.enabled('app.switchApplet1')).toBe(false);
  });
});

describe('with a second applet', () => {
  it('shows the switcher in order and switches on click', async () => {
    app = await withLabs();
    expect(byTestId('shell.switcher.database')?.getAttribute('aria-current')).toBe('page');
    expect(
      [...document.querySelectorAll('[data-testid^="shell.switcher."]')].map((el) =>
        el.getAttribute('data-testid'),
      ),
    ).toEqual(['shell.switcher.database', 'shell.switcher.labs']);
    byTestId('shell.switcher.labs')?.click();
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('labs');
    expect(app.shell.context.get('applet.id')).toBe('labs');
    expect(await waitFor('labs.welcome')).not.toBeNull();
    expect(byTestId('shell.switcher.labs')?.getAttribute('aria-current')).toBe('page');
  });

  // Design language D3, Review Focus 4: the active tile is unmistakable; the others are flat.
  it('marks the active tile with the accent fill, its ring and the selection bar', async () => {
    app = await withLabs();
    const active = byTestId('shell.switcher.database');
    expect(active?.className).toContain('bg-accent-soft');
    expect(active?.className).toContain('shadow-[inset_0_0_0_1px_var(--accent-ring)]');
    expect(active?.querySelector('[data-testid="shell.rail.marker"]')).not.toBeNull();
    const other = byTestId('shell.switcher.labs');
    expect(other?.className).not.toContain('bg-accent-soft');
    expect(other?.className).toContain('text-text-2');
    expect(other?.querySelector('[data-testid="shell.rail.marker"]')).toBeNull();
  });

  // Design language §7 item 11, home design H1: the monochrome mark at the top of the rail is the Home tile.
  it('shows the mark at the top of the rail as the Home tile', async () => {
    app = await withLabs();
    const tiles = [...(byTestId('shell.switcher')?.querySelectorAll('button') ?? [])].map((b) =>
      b.getAttribute('data-testid'),
    );
    expect(tiles.slice(0, 3)).toEqual(['shell.rail.home', 'shell.switcher.database', 'shell.switcher.labs']);
    const mark = byTestId('shell.rail.mark');
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
    expect(mark?.closest('button')?.getAttribute('data-testid')).toBe('shell.rail.home');
    expect(mark?.querySelector('svg')?.getAttribute('fill')).toBe('currentColor');
    byTestId('shell.rail.home')?.click();
    await settle();
    expect(app.shell.workspace.home).toBe(true);
    expect(byTestId('shell.switcher.database')?.getAttribute('aria-current')).toBeNull();
  });

  // Discovery lists applets by folder name; positions follow the switcher's order.
  it('switches by switcher position whatever order the applets arrive in', async () => {
    app = await mountTestApp({
      applets: [labsApplet, databaseApplet],
      features: [fixtureFeature, labsFeature],
      catalogs: [fixtureCatalog, labsCatalog],
    });
    ctrlAlt('2', 'Digit2');
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('labs');
    ctrlAlt('1', 'Digit1');
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('database');
  });

  it('switches with Ctrl+Alt+<n> and offers "Go to" entries in the palette', async () => {
    app = await withLabs();
    ctrlAlt('2', 'Digit2');
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('labs');
    const goTo = app.shell.commands.paletteCommands().map((c) => c.id);
    expect(goTo).toContain('app.goToApplet.database');
    expect(goTo).not.toContain('app.goToApplet.labs');
    ctrlAlt('1', 'Digit1');
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('database');
  });

  // UI clarity audit 2, item 33: the palette names the applet another applet's matching command belongs to.
  it("says which applet a matching command of another applet runs in, and doesn't run it", async () => {
    app = await withLabs();
    app.shell.palette.value = true;
    await settle();
    const input = byTestId('shell.palette.input') as HTMLInputElement;
    input.value = 'run the bench';
    input.dispatchEvent(new Event('input'));
    await settle();
    expect(byTestId('shell.palette.hidden.labsBench.run')?.textContent).toContain('Only in Labs');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    expect(labsRuns).toEqual([]);
  });

  it("scopes an applet's commands, panels and welcome view to it", async () => {
    app = await withLabs();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await settle();
    expect(byTestId('shell.sidebar.labs.tree')).toBeNull();
    expect(app.shell.commands.enabled('labsBench.run')).toBe(false);
    expect(app.shell.commands.enabled('labsBench.everywhere')).toBe(true);
    expect(app.shell.commands.paletteCommands().map((c) => c.id)).not.toContain('labsBench.run');
    key('l', { code: 'KeyL', ctrlKey: true, altKey: true });
    await settle();
    expect(labsRuns).toEqual([]);
    await app.shell.commands.run('labsBench.everywhere', undefined, 'palette');
    expect(labsRuns).toEqual(['everywhere']);
    expect(app.shell.workspace.activeApplet).toBe('database');
  });

  it('switches to another applet when its command is executed by id', async () => {
    app = await withLabs();
    await app.shell.commands.execute('labsBench.run');
    expect(labsRuns).toEqual(['run']);
    expect(app.shell.workspace.activeApplet).toBe('labs');
    await expect(app.shell.commands.execute('app.switchApplet', { appletId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it("keeps the database applet's tabs and each applet's layout while switching, and across a reload", async () => {
    const storage = memoryStorage();
    app = await withLabs(storage);
    await openConnection(app, CONNECTION_IDS.localSqlite);
    app.shell.tabs.open({
      type: 'fixture.note',
      title: 'kept',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'kept' },
    });
    app.shell.workspace.layout.sidebarWidth = 300;
    await app.shell.commands.execute('app.switchApplet', { appletId: 'labs' });
    expect(app.shell.workspace.layout.sidebarWidth).toBe(260);
    app.shell.workspace.layout.sidebarWidth = 222;
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle();
    expect(app.shell.workspace.layout.sidebarWidth).toBe(300);
    expect(app.shell.workspace.tabs.map((t) => t.title)).toEqual(['kept']);
    expect(byTestId('shell.workspace')).not.toBeNull();
    await app.shell.commands.execute('app.switchApplet', { appletId: 'labs' });
    await settle(650);
    app.unmount();

    app = await withLabs(storage);
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('labs');
    expect(app.shell.workspace.layout.sidebarWidth).toBe(222);
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    expect(app.shell.workspace.layout.sidebarWidth).toBe(300);
    expect(app.shell.workspace.tabs.map((t) => t.title)).toEqual(['kept']);
  });

  it('falls back to the first applet when the saved one is gone, and keeps its saved part', async () => {
    const storage = memoryStorage();
    app = await withLabs(storage);
    await app.shell.commands.execute('app.switchApplet', { appletId: 'labs' });
    await settle(650);
    app.unmount();
    app = await mountTestApp({ storage });
    await settle();
    expect(app.shell.workspace.activeApplet).toBe('database');
    expect(Object.keys(app.shell.workspace.applets)).toEqual(['labs']);
    await settle(650);
    const saved = await app.shell.core.client.workspace.load({ windowId: app.shell.workspace.windowId });
    expect(Object.keys(saved?.applets ?? {})).toEqual(['labs']);
  });
});

describe('{brand} in UI text', () => {
  it('fills the product name from @suite/brand', async () => {
    app = await withLabs();
    expect(app.shell.i18n.global.t('labs.brand')).toBe(`${brand.name} Labs`);
  });

  it("discovers the database applet's strings", () => {
    const i18n = createShellI18n(discoverFeatureLocales());
    expect(i18n.global.t('database.title')).toBe(appletTitle('database'));
    expect(i18n.global.t('database.fullTitle')).toBe(appletFullTitle('database'));
  });
});
