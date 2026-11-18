import type { PreloadApi } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { shallowRef } from 'vue';

import databaseApplet from '#app/applets/database/applet';
import { defineFeature } from '../types';
import { fixtureCatalog, fixtureFeature } from './fixtures/everything';
import { labsApplet, labsCatalog, labsFeature } from './fixtures/labs';
import { byTestId, CONNECTION_IDS, mountTestApp, openConnection, settle, type TestApp } from './harness';

// Suite integration §5.1 and design language D3 (§3 items 1 and 5): the title bar is always shown, with the breadcrumb
// in the centre (the pickers and the search field moved to the sidebar in UI-1); it is the macOS drag region in place
// of the old strips.
// The environment cue tints the whole bar for production and staging, and follows the applet on screen: the database
// applet's connection there, the Project environment elsewhere. The accent (the macOS frame tint and the connection
// dot) still follows the active Project environment unless a connection is active.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  document.documentElement.style.removeProperty('--accent-window');
});

const nothing = () => () => undefined;
const macPreload: PreloadApi = {
  platform: 'darwin',
  versions: { app: '0', electron: '0', chrome: '0', node: '0' },
  windowId: 'w-test',
  isTestBuild: true,
  connectCore: () => Promise.reject(new Error('unused')),
  onCoreRestart: nothing,
  dialogs: {
    openFile: () => Promise.resolve(null),
    saveFile: () => Promise.resolve(null),
    openDirectory: () => Promise.resolve(null),
  },
  shell: { openExternal: () => Promise.resolve(), showItemInFolder: () => undefined },
  menu: { setModel: () => undefined, onCommand: nothing },
  window: {
    setAccent: () => undefined,
    setBackground: () => undefined,
    setTitle: () => undefined,
    newWindow: () => undefined,
    close: () => undefined,
    onOpenRequest: nothing,
  },
};

const accent = (): string => document.documentElement.style.getPropertyValue('--accent-window');

describe('title bar', () => {
  it('shows with the flag off, clears the traffic lights and leaves no drag strips', async () => {
    app = await mountTestApp({ preload: macPreload, settings: { 'labs.projects': false } });
    const bar = byTestId('shell.titlebar');
    expect(bar).not.toBeNull();
    // 28 px after the traffic lights, which end at 68 px (UI design pass, 2026-11-14).
    expect(bar?.className).toContain('pl-[96px]');
    expect(byTestId('shell.titlebar.breadcrumb')).not.toBeNull();
    // Search moved to the sidebar (UI-1), with ⌘K, which opens the palette (design language §7 item 6).
    expect(bar?.querySelector('button')).toBeNull();
    expect(
      byTestId('shell.nav.search')?.querySelector('[data-testid="shared.shortcut.app.commandPalette"]')
        ?.textContent,
    ).toBe('⌘K');
    // happy-dom drops -webkit-app-region; the browser test checks the drag regions.
    expect(byTestId('shell.welcome.drag')).toBeNull();
  });

  it('has no traffic-light inset outside macOS', async () => {
    app = await mountTestApp({ settings: { 'labs.projects': true } });
    expect(byTestId('shell.titlebar')?.className).toContain('pl-3');
  });

  it('names the applet, the connection and the tab in the breadcrumb', async () => {
    app = await mountTestApp();
    const crumbs = (): string[] =>
      [
        ...(byTestId('shell.titlebar.breadcrumb')?.querySelectorAll(
          '[data-testid^="shell.titlebar.crumb."]',
        ) ?? []),
      ].map((el) => el.textContent?.trim() ?? '');
    expect(crumbs()).toHaveLength(1);
    await openConnection(app, CONNECTION_IDS.localSqlite);
    expect(crumbs().slice(1)).toEqual(['local.sqlite']);
    app.shell.tabs.open({
      type: 'fixture.note',
      title: 'note',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'orders' },
    });
    await settle();
    expect(crumbs().slice(1)).toEqual(['local.sqlite', 'Note orders']);
    // UI hunt 4 (design question, the coordinator's call): at a narrow width the applet's name stays whole, and the
    // long connection or tab crumb truncates first.
    expect(byTestId('shell.titlebar.crumb.applet')?.classList.contains('shrink-0')).toBe(true);
    for (const key of ['connection', 'tab'])
      expect(byTestId(`shell.titlebar.crumb.${key}`)?.classList.contains('min-w-0')).toBe(true);
  });

  it('names a page in the breadcrumb', async () => {
    app = await mountTestApp({
      features: [
        fixtureFeature,
        defineFeature({
          id: 'pages-test',
          pages: [
            {
              id: 'somewhere',
              title: 'shell.switcher.settings',
              component: () => Promise.resolve({ render: () => null }),
            },
          ],
        }),
      ],
    });
    app.shell.featureContext.pages.open('somewhere');
    await settle();
    expect(byTestId('shell.titlebar.crumb.page')?.textContent?.trim()).toBe('Settings');
    // The page names the part on screen, which becomes the last part (board PatTitleBar: "Settings / Appearance").
    app.shell.featureContext.pages.section('Appearance');
    await settle();
    expect(crumbTexts()).toEqual(['Settings', 'Appearance']);
    expect(currentCrumbs()).toEqual(['Appearance']);
    // Opening a page again starts without a part.
    app.shell.featureContext.pages.open('somewhere');
    await settle();
    expect(crumbTexts()).toEqual(['Settings']);
  });

  it('marks only the last part as the current one (board PatTitleBar)', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    expect(crumbTexts()).toHaveLength(2);
    expect(currentCrumbs()).toEqual(['local.sqlite']);
    // v2 (board PatTitleBar): the breadcrumb starts at the left, the applet's crumb leads with its icon, the last is
    // semibold.
    expect(byTestId('shell.titlebar.breadcrumb')?.className).toContain('justify-start');
    expect(byTestId('shell.titlebar.crumb.applet')?.querySelector('svg')).not.toBeNull();
    expect(crumbs().at(-1)?.className).toContain('font-semibold');
  });
});

const crumbs = (): HTMLElement[] => [
  ...(byTestId('shell.titlebar.breadcrumb')?.querySelectorAll<HTMLElement>(
    '[data-testid^="shell.titlebar.crumb."] > span',
  ) ?? []),
];
const crumbTexts = (): string[] => crumbs().map((el) => el.textContent?.trim() ?? '');
const currentCrumbs = (): string[] =>
  crumbs()
    .filter((el) => el.getAttribute('aria-current') === 'page')
    .map((el) => el.textContent?.trim() ?? '');

describe('environment cue', () => {
  const bar = (): HTMLElement | null => byTestId('shell.titlebar');
  const pill = (): HTMLElement | null => byTestId('shell.titlebar.envCue');
  /** The colour the bar is tinted with, or null while it keeps its own surface. */
  const tint = (): string | null =>
    bar()?.hasAttribute('data-env-tint') ? (bar()?.style.getPropertyValue('--env-tint-color') ?? null) : null;
  const untinted = (): boolean =>
    !bar()?.hasAttribute('data-env-tint') && !bar()?.getAttribute('style')?.includes('--env');

  // The maintainer, 2026-11-15: the tint alone carries production and staging; no line along the top.
  it('tints the whole bar for production, red whatever the colour, and for staging in its colour; local keeps the frame', async () => {
    app = await mountTestApp();
    expect(untinted()).toBe(true);
    // The SQLite fixture opens without prompts; saved as production with a green colour of its own.
    const config = await app.shell.core.client.connections.get({ id: CONNECTION_IDS.localSqlite });
    const save = async (fields: Partial<typeof config>): Promise<void> => {
      app?.shell.connections.upsert(
        await app.shell.core.client.connections.save({ draft: { ...config, ...fields } }),
      );
      await settle();
    };
    await save({ environment: 'production', color: '#16a34a' });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    // UI clarity audit 2, item 5: the bar says why it is tinted, with the connection's name.
    expect(pill()?.textContent).toContain(`${config.name} · Production`);
    expect(pill()?.getAttribute('title')).toBe(
      `${config.name} · Production: this window has a connection open in that environment.`,
    );
    // Production tints the whole bar red, whatever the connection's own colour.
    expect(tint()).toBe('var(--env-production)');
    expect(byTestId('shell.envCue.hairline')).toBeNull();
    await save({ environment: 'staging', color: '#7c3aed' });
    expect(tint()).toMatch(/#7c3aed|rgb\(124, 58, 237\)/);
    expect(pill()?.textContent).toContain(`${config.name} · Staging`);
    await save({ environment: 'local', color: null });
    // Local keeps the frame; the chip still names the connection, with a grey dot (board PatTitleBar).
    expect(pill()?.textContent).toContain(`${config.name} · Local`);
    expect(untinted()).toBe(true);
  });

  it('puts the chip right of the breadcrumb, only while the connected applet is on screen', async () => {
    app = await mountTestApp({
      applets: [databaseApplet, labsApplet],
      features: [fixtureFeature, labsFeature],
      catalogs: [fixtureCatalog, labsCatalog],
    });
    expect(pill()).toBeNull();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const chip = pill();
    expect(chip).not.toBeNull();
    const breadcrumb = byTestId('shell.titlebar.breadcrumb');
    expect(breadcrumb?.compareDocumentPosition(chip as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // Home and pages aren't connected: no chip.
    app.shell.workspace.home = true;
    await settle();
    expect(pill()).toBeNull();
    app.shell.workspace.home = false;
    await settle();
    expect(pill()).not.toBeNull();
    // Another applet isn't pointed at the database connection.
    await app.shell.commands.execute('app.switchApplet', { appletId: 'labs' });
    await settle();
    expect(pill()).toBeNull();
  });

  it("opens the Project's environment menu from the chip while there is one to switch", async () => {
    let opened = 0;
    // Reactive, as the projects store is.
    const switchable = shallowRef(false);
    const projects = defineFeature({
      id: 'projects-test',
      commands: [
        {
          id: 'projects.switchEnvironment',
          title: 'shell.switcher.settings',
          when: () => switchable.value,
          run: () => void opened++,
        },
      ],
    });
    app = await mountTestApp({ features: [fixtureFeature, projects] });
    const config = await app.shell.core.client.connections.get({ id: CONNECTION_IDS.localSqlite });
    app.shell.connections.upsert(
      await app.shell.core.client.connections.save({ draft: { ...config, environment: 'production' } }),
    );
    await openConnection(app, CONNECTION_IDS.localSqlite);
    // No environment to switch: the chip is only the cue.
    expect(pill()?.tagName).toBe('SPAN');
    switchable.value = true;
    await settle();
    expect(pill()?.tagName).toBe('BUTTON');
    pill()?.click();
    await settle();
    expect(opened).toBe(1);
  });

  // The maintainer, 2026-11-15: another applet turned red on a Project whose only environment is Local.
  it('keeps the frame in another applet on a Local Project while a production connection is open', async () => {
    app = await mountTestApp({
      applets: [databaseApplet, labsApplet],
      features: [fixtureFeature, labsFeature],
      catalogs: [fixtureCatalog, labsCatalog],
      settings: { 'labs.projects': true },
    });
    app.shell.workspace.environmentTag = 'local';
    app.shell.workspace.scopeLabel = 'shop · Local';
    const config = await app.shell.core.client.connections.get({ id: CONNECTION_IDS.localSqlite });
    app.shell.connections.upsert(
      await app.shell.core.client.connections.save({ draft: { ...config, environment: 'production' } }),
    );
    await openConnection(app, CONNECTION_IDS.localSqlite);
    expect(tint()).toBe('var(--env-production)');
    await app.shell.commands.execute('app.switchApplet', { appletId: 'labs' });
    await settle();
    expect(untinted()).toBe(true);
  });

  it("uses the Project environment's cue without a connection", async () => {
    app = await mountTestApp({ settings: { 'labs.projects': true } });
    app.shell.workspace.environmentTag = 'staging';
    app.shell.workspace.scopeLabel = 'shop · Staging';
    await settle();
    expect(tint()).toBe('var(--env-staging-tint)');
    // The environment picker names the Project environment, so the bar adds no second pill.
    expect(pill()).toBeNull();
  });
});

describe('accent', () => {
  it('takes the active environment tag when no connection is active, and the connection wins', async () => {
    app = await mountTestApp({ settings: { 'labs.projects': true } });
    app.shell.workspace.environmentTag = 'staging';
    await settle();
    expect(accent()).toBe('var(--env-staging)');
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await settle();
    expect(accent()).not.toBe('var(--env-staging)');
    expect(accent()).toBe(
      app.shell.connections.active?.color ?? `var(--env-${app.shell.connections.active?.environment})`,
    );
  });

  it('ignores the environment with the flag off', async () => {
    app = await mountTestApp({ settings: { 'labs.projects': false } });
    app.shell.workspace.environmentTag = 'production';
    await settle();
    expect(accent()).toBe('');
  });
});
