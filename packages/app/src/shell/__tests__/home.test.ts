import { appletDescriptor, appletName, brand } from '@suite/brand';
import type { MenuModel, MenuModelItem } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';
import { ref } from 'vue';

import databaseApplet from '#app/applets/database/applet';
import sitesApplet from '#app/applets/sites/applet';
import { createHome, leaveHomeOnActivation } from '../home';
import { insertTab } from '../split/model';
import { setLayout, useWorkspaceStore } from '../stores/workspace';
import {
  defineFeature,
  type FeatureContext,
  type HomeProjectDefinition,
  type HomeToolDefinition,
} from '../types';
import { fixtureCatalog, fixtureFeature } from './fixtures/everything';
import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from './harness';

// Home (UI design pass §3): the Project and the applets' rows features contribute, and the window's start screen.

const project = (over: Partial<HomeProjectDefinition> = {}): HomeProjectDefinition => ({
  current: () => ({
    name: 'shop',
    folder: '/Users/ana/Code/shop',
    environments: [
      { key: 'local', name: 'Local', tag: 'local', current: true },
      { key: 'staging', name: 'Staging', tag: 'staging', current: false },
      { key: 'production', name: 'Production', tag: 'production', current: false },
    ],
  }),
  openSettings: () => undefined,
  ...over,
});
const tool = (applet: string, over: Partial<HomeToolDefinition> = {}): HomeToolDefinition => ({
  applet,
  state: () => null,
  ...over,
});

describe('the Home contribution point', () => {
  it('holds one Project, cleared by the function it returns', () => {
    const home = createHome();
    const definition = project();
    const clear = home.project(definition);
    expect(home.projectDefinition).toBe(definition);
    expect(() => home.project(project())).toThrow(/Project/);
    clear();
    expect(home.projectDefinition).toBeNull();
  });

  it('keeps one row per applet, removed by the function it returns', () => {
    const home = createHome();
    const remove = home.tool(tool('database'));
    home.tool(tool('sites'));
    expect([...home.tools.keys()]).toEqual(['database', 'sites']);
    expect(() => home.tool(tool('database'))).toThrow(/database/);
    remove();
    expect([...home.tools.keys()]).toEqual(['sites']);
    // The applet's row is free again.
    home.tool(tool('database'));
    expect(home.tools.has('database')).toBe(true);
  });
});

describe('Home steps aside', () => {
  // Review Focus 1 (unit half): what is brought to the front behind Home is shown; a reopen isn't a bring-to-front.
  const setup = () => {
    setActivePinia(createPinia());
    const workspace = useWorkspaceStore();
    workspace.setActiveConnection('c1');
    workspace.home = true;
    const stop = leaveHomeOnActivation(workspace);
    return { workspace, stop };
  };

  it('when another connection becomes active', async () => {
    const { workspace, stop } = setup();
    workspace.setActiveConnection('c2');
    await settle();
    expect(workspace.home).toBe(false);
    stop();
  });

  it('not when the same connection is set again (a background reopen)', async () => {
    const { workspace, stop } = setup();
    workspace.setActiveConnection('c1');
    await settle();
    expect(workspace.home).toBe(true);
    stop();
  });

  it('not when the connection goes away (a reopen that failed)', async () => {
    const { workspace, stop } = setup();
    workspace.setActiveConnection(null);
    await settle();
    expect(workspace.home).toBe(true);
    stop();
  });

  it('when another tab becomes active', async () => {
    const { workspace, stop } = setup();
    const bucket = workspace.current();
    bucket.tabs.push({
      id: 't1',
      type: 'fixture.note',
      title: 'n',
      connectionId: 'c1',
      pinned: false,
      payload: { text: 'x' },
    });
    // The tab joins the active pane (WP 5.14), whose empty front becomes it.
    setLayout(bucket, insertTab(bucket.groups, bucket.groups.activeGroupId, 't1'));
    await settle();
    expect(workspace.home).toBe(false);
    stop();
  });
});

describe('the start screen', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  it('starts on Home', async () => {
    app = await mountTestApp();
    expect(app.shell.workspace.home).toBe(true);
  });

  it('starts a window opened for a connection on it, not on Home', async () => {
    app = await mountTestApp({ connectionId: CONNECTION_IDS.localSqlite });
    expect(app.shell.workspace.home).toBe(false);
  });

  it("doesn't save Home with the workspace", async () => {
    app = await mountTestApp();
    expect(Object.keys(app.shell.workspace.snapshot())).not.toContain('home');
  });

  it('leaves Home when an applet is switched to', async () => {
    app = await mountTestApp();
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    expect(app.shell.workspace.home).toBe(false);
  });

  it('hides the hidden tab from tab commands while Home shows', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const id = app.shell.tabs.open({
      type: 'fixture.note',
      title: 'n',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'hello' },
    });
    await settle();
    expect(app.shell.context.get('tab.id')).toBe(id);
    app.shell.workspace.home = true;
    await settle();
    expect(app.shell.context.get('tab.id')).toBeNull();
    expect(app.shell.context.get('tab.type')).toBeNull();
    expect(app.shell.commands.enabled('app.closeTab')).toBe(false);
    app.shell.workspace.home = false;
    await settle();
    expect(app.shell.context.get('tab.id')).toBe(id);
  });

  it('gives features a way to set the Project and add rows', async () => {
    app = await mountTestApp();
    const clear = app.shell.featureContext.home.project(project());
    const remove = app.shell.featureContext.home.tool(tool('database'));
    expect(app.shell.home.projectDefinition).not.toBeNull();
    expect([...app.shell.home.tools.keys()]).toEqual(['database']);
    clear();
    remove();
    expect(app.shell.home.projectDefinition).toBeNull();
    expect(app.shell.home.tools.size).toBe(0);
  });
});

describe('the Home view', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  const key = (k: string, code: string): void => {
    // Mod is Ctrl in happy-dom (its user agent isn't a Mac).
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: k,
        code,
        ctrlKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  const catalog = { test: { see: 'See what happened', review: 'Review it' } };

  /** Mounts the app with a test feature whose `setup` contributes to Home, beside the database and sites applets. */
  const withHome = (
    setup: (ctx: FeatureContext) => () => void,
    commands: Parameters<typeof defineFeature>[0]['commands'] = [],
  ) =>
    mountTestApp({
      applets: [databaseApplet, sitesApplet],
      features: [fixtureFeature, defineFeature({ id: 'home-test', commands, setup })],
      catalogs: [fixtureCatalog, catalog],
    });
  /** Sets the Project and adds `tools`. */
  const contribute =
    (definition: HomeProjectDefinition, ...tools: HomeToolDefinition[]) =>
    (ctx: FeatureContext) => {
      const stops = [ctx.home.project(definition), ...tools.map((t) => ctx.home.tool(t))];
      return () => stops.forEach((stop) => stop());
    };

  it('is the start screen: the main region says Home, the breadcrumb names the product', async () => {
    app = await mountTestApp();
    expect(byTestId('shell.home')).not.toBeNull();
    expect(document.querySelector('main')?.getAttribute('aria-label')).toBe('Home');
    expect(byTestId('shell.titlebar.crumb.home')?.textContent?.trim()).toBe(brand.name);
    expect(byTestId('shell.titlebar.crumb.applet')).toBeNull();
  });

  it('welcomes when there is no Project: a title, one line, the choices it can run and a quiet line', async () => {
    app = await mountTestApp();
    expect(byTestId('home.empty')).not.toBeNull();
    expect(byTestId('home.header')).toBeNull();
    expect(byTestId('home.empty.title')?.tagName).toBe('H1');
    expect(byTestId('home.empty.title')?.textContent?.trim()).toBe(`Welcome to ${brand.name}`);
    expect(byTestId('home.empty.local')?.textContent).toBe('Stays on this computerNo account needed');
    // Calm-UI pass (2026-12-30): no tiles over the welcome.
    expect(byTestId('home.empty')?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    // Without the commands there is nothing to offer.
    expect(document.querySelectorAll('[data-testid^="home.empty.action."]')).toHaveLength(0);
  });

  it('offers a project folder first, then adding a database, each as a start card', async () => {
    const ran: string[] = [];
    app = await withHome(
      () => () => undefined,
      [
        { id: 'connections.new', title: 'test.see', run: () => void ran.push('connect') },
        { id: 'projects.open', title: 'test.see', run: () => void ran.push('project') },
        { id: 'connections.importExternal', title: 'test.see', run: () => void ran.push('import') },
      ],
    );
    const actions = [...document.querySelectorAll<HTMLElement>('[data-testid^="home.empty.action."]')];
    // Nothing found in other apps: no "Bring your connections".
    expect(actions.map((a) => a.dataset['testid'])).toEqual([
      'home.empty.action.project',
      'home.empty.action.connect',
    ]);
    expect(actions[0]?.textContent?.trim()).toBe('Open a project folder');
    // Hunt 5, design question 1: what a project folder brings, as one set of names, like the other cards' facts: one
    // quiet line of words, no chips (calm-UI pass).
    const facts = (key: string) =>
      [...(byTestId(`home.empty.facts.${key}`)?.children ?? [])].map((fact) => fact.textContent?.trim());
    expect(facts('project')).toEqual(['Databases', 'Sites', 'Servers']);
    expect(byTestId('home.empty')?.querySelector('[data-slot="chip"]')).toBeNull();
    expect(actions[1]?.textContent?.trim()).toBe('Add a database');
    expect(facts('connect')).toEqual(['PostgreSQL', 'MySQL', 'SQLite', 'and more']);
    for (const action of actions) action.click();
    await settle();
    expect(ran).toEqual(['project', 'connect']);
  });

  it('offers to bring in connections other apps have, naming them', async () => {
    const ran: unknown[] = [];
    const apps = [
      { source: 'tableplus', name: 'TablePlus', status: 'found', found: true, count: 3 },
      { source: 'beekeeper', name: 'Beekeeper Studio', status: 'found', found: true, count: 1 },
      { source: 'dbeaver', name: 'DBeaver', status: 'notFound', found: false, count: null },
    ];
    app = await withHome(
      () => () => undefined,
      [
        { id: 'importConnections.detect', title: 'test.see', run: () => apps },
        { id: 'connections.importExternal', title: 'test.see', run: (args) => void ran.push(args) },
      ],
    );
    const action = await waitFor('home.empty.action.import');
    expect(action.textContent?.trim()).toBe('Bring your connections');
    // How many, then the apps, as one line of words.
    expect(
      [...(byTestId('home.empty.facts.import')?.children ?? [])].map((fact) => fact.textContent),
    ).toEqual(['4 found', 'TablePlus', 'Beekeeper Studio']);
    action.click();
    await settle();
    expect(ran).toEqual([undefined]);
  });

  it("holds the import card's place while the other apps are checked, so the row doesn't move", async () => {
    let answer: (apps: unknown[]) => void = () => undefined;
    const checked = new Promise<unknown[]>((resolve) => (answer = resolve));
    app = await withHome(
      () => () => undefined,
      [
        { id: 'importConnections.detect', title: 'test.see', run: () => checked },
        { id: 'connections.importExternal', title: 'test.see', run: () => undefined },
      ],
    );
    const placeholder = await waitFor('home.empty.placeholder');
    expect(placeholder.getAttribute('aria-hidden')).toBe('true');
    expect(byTestId('home.empty.action.import')).toBeNull();
    answer([{ source: 'tableplus', name: 'TablePlus', status: 'found', found: true, count: 2 }]);
    await waitFor('home.empty.action.import');
    expect(byTestId('home.empty.placeholder')).toBeNull();
  });

  it('drops the placeholder when the check finds no other apps', async () => {
    app = await withHome(
      () => () => undefined,
      [
        { id: 'importConnections.detect', title: 'test.see', run: () => [] },
        { id: 'connections.importExternal', title: 'test.see', run: () => undefined },
      ],
    );
    await waitFor('home.empty');
    await settle();
    await settle();
    expect(byTestId('home.empty.placeholder')).toBeNull();
    expect(byTestId('home.empty.action.import')).toBeNull();
  });

  it("shows the window's Project: its name, its folder, how many environments, and the Project button", async () => {
    let opened = 0;
    app = await withHome(contribute(project({ openSettings: () => void opened++ })));
    expect(byTestId('home.empty')).toBeNull();
    expect(byTestId('home.title')?.closest('h1')).not.toBeNull();
    expect(byTestId('home.title')?.textContent).toBe('shop');
    expect(byTestId('home.folder')?.textContent).toBe('/Users/ana/Code/shop');
    expect(byTestId('home.summary')?.textContent?.trim()).toBe('3 environments');
    const settings = byTestId('home.action.projectSettings');
    expect(settings?.textContent?.trim()).toBe('Project');
    expect(settings?.getAttribute('data-variant')).toBe('outline');
    settings?.click();
    expect(opened).toBe(1);
  });

  it('shows one card per environment, the one you work in marked', async () => {
    app = await withHome(contribute(project()));
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid^="home.environment."]')].filter(
      (el) => el.dataset['testid']?.split('.').length === 3,
    );
    expect(cards.map((card) => card.dataset['testid'])).toEqual([
      'home.environment.local',
      'home.environment.staging',
      'home.environment.production',
    ]);
    expect(cards[0]?.textContent).toContain('Local');
    expect(byTestId('home.environment.local.current')?.textContent?.trim()).toBe('Working here');
    expect(byTestId('home.environment.staging.current')).toBeNull();
  });

  it('shows a stat tile for each applet that counts something, and it opens the applet', async () => {
    app = await withHome(
      contribute(
        project(),
        tool('database', {
          stat: () => ({ value: 3, label: 'Databases', badge: { text: 'All reachable', tone: 'success' } }),
        }),
        tool('sites', { stat: () => ({ value: 1, label: 'Site running', fact: 'shop.localhost' }) }),
      ),
    );
    const tiles = [...document.querySelectorAll<HTMLElement>('[data-testid^="home.stat."]')];
    expect(tiles.map((tile) => tile.dataset['testid'])).toEqual(['home.stat.database', 'home.stat.sites']);
    expect(tiles[0]?.textContent).toContain('3');
    expect(tiles[0]?.textContent).toContain('Databases');
    expect(tiles[0]?.querySelector('[data-tone="success"]')?.textContent?.trim()).toBe('All reachable');
    // The fact is quiet words, not a chip (calm-UI pass).
    expect(tiles[1]?.querySelector('[data-slot="stat-tile-extra"]')?.textContent?.trim()).toBe(
      'shop.localhost',
    );
    expect(tiles[1]?.querySelector('[data-slot="chip"]')).toBeNull();
    tiles[1]?.click();
    await settle();
    expect(app.shell.workspace.home).toBe(false);
    expect(app.shell.workspace.activeApplet).toBe('sites');
  });

  it('shows no stat tiles when no applet counts anything', async () => {
    app = await withHome(contribute(project(), tool('sites', { stat: () => null })));
    expect(byTestId('home.stats')).toBeNull();
  });

  it('welcomes again once the Project goes', async () => {
    const shown = ref(true);
    app = await withHome(
      contribute(
        project({
          current: () => (shown.value ? { name: 'shop', folder: '/shop', environments: [] } : null),
        }),
      ),
    );
    expect(byTestId('home.header')).not.toBeNull();
    shown.value = false;
    await settle();
    expect(byTestId('home.header')).toBeNull();
    expect(byTestId('home.empty')).not.toBeNull();
  });

  it('lists every applet in sidebar order with its state, or what it is for, and opens it', async () => {
    app = await withHome(
      contribute(
        project(),
        tool('sites', { state: () => ({ text: 'Running at shop.localhost', tone: 'success' }) }),
      ),
    );
    expect(byTestId('home.section.tools')?.querySelector('h2')?.textContent?.trim()).toBe('Jump back in');
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid^="home.tool."]')].filter(
      (el) => el.dataset['testid']?.split('.').length === 3,
    );
    expect(rows.map((row) => row.dataset['testid'])).toEqual(['home.tool.database', 'home.tool.sites']);
    expect(rows.map((row) => row.tagName)).toEqual(['BUTTON', 'BUTTON']);
    expect(rows[0]?.textContent).toContain(appletName('database'));
    // No row from the applet: what it is for, as a fact without a dot.
    expect(byTestId('home.tool.database.state')?.textContent).toBe(appletDescriptor('database'));
    expect(byTestId('home.tool.database.state')?.querySelector('[data-slot="badge-dot"]')).toBeNull();
    // The applet's icon, bare: no tile (calm-UI pass).
    expect(rows[0]?.querySelector('svg')).not.toBeNull();
    expect(rows[0]?.querySelector('[data-slot="icon-tile"], [data-slot="chip"]')).toBeNull();
    const sites = byTestId('home.tool.sites.state');
    expect(sites?.textContent?.trim()).toBe('Running at shop.localhost');
    expect(sites?.getAttribute('data-tone')).toBe('success');
    rows[1]?.click();
    await settle();
    expect(app.shell.workspace.home).toBe(false);
    expect(app.shell.workspace.activeApplet).toBe('sites');
  });

  it('truncates a long state to its row, the whole sentence in its tooltip', async () => {
    const long = 'Add a GitHub account in Settings to see what waits for you';
    app = await withHome(
      contribute(
        project(),
        tool('database', { state: () => ({ text: long }) }),
        tool('sites', { state: () => ({ text: long, tone: 'warning' }) }),
      ),
    );
    for (const id of ['home.tool.database.state', 'home.tool.sites.state']) {
      const state = byTestId(id);
      expect(state?.getAttribute('title')).toBe(long);
      expect(state?.querySelector('span.truncate')?.textContent).toBe(long);
    }
  });

  it('shows one notice, a failure before what needs you; its button runs, then shows the applet', async () => {
    const ran: string[] = [];
    const failed = ref(true);
    app = await withHome(
      contribute(
        project(),
        tool('database', {
          notice: () => ({
            tone: 'needsYou',
            text: 'A change waits for review.',
            action: { label: 'test.review', run: () => void ran.push('review') },
          }),
        }),
        tool('sites', {
          notice: () =>
            failed.value
              ? {
                  tone: 'failed',
                  text: 'shop stopped unexpectedly.',
                  action: { label: 'test.see', run: () => void ran.push('logs') },
                }
              : null,
        }),
      ),
    );
    expect(document.querySelectorAll('[data-testid="home.notice"]')).toHaveLength(1);
    const notice = byTestId('home.notice');
    expect(notice?.getAttribute('data-tone')).toBe('failed');
    expect(notice?.textContent).toContain('shop stopped unexpectedly.');
    expect(byTestId('home.notice.action')?.textContent?.trim()).toBe('See what happened');
    byTestId('home.notice.action')?.click();
    await settle();
    expect(ran).toEqual(['logs']);
    expect(app.shell.workspace.home).toBe(false);
    expect(app.shell.workspace.activeApplet).toBe('sites');

    await app.shell.commands.execute('shell.home');
    failed.value = false;
    await settle();
    expect(byTestId('home.notice')?.getAttribute('data-tone')).toBe('needsYou');
    expect(byTestId('home.notice')?.textContent).toContain('A change waits for review.');
  });

  it("says first when the Project's file can't be read; its button opens the Project", async () => {
    let opened = 0;
    const base = project().current();
    app = await withHome(
      contribute(
        project({
          current: () => (base ? { ...base, fileError: true } : null),
          openSettings: () => void opened++,
        }),
        tool('sites', {
          notice: () => ({
            tone: 'failed',
            text: 'shop stopped unexpectedly.',
            action: { label: 'test.see', run: () => undefined },
          }),
        }),
      ),
    );
    const notice = await waitFor('home.fileError');
    expect(notice.getAttribute('data-tone')).toBe('failed');
    expect(notice.textContent).toContain(
      'The project file can’t be read, so this Project keeps its last good environments.',
    );
    // At most one notice: the applet's waits until the file reads again.
    expect(byTestId('home.notice')).toBeNull();
    expect(byTestId('home.fileError.open')?.textContent?.trim()).toBe('Show the error');
    byTestId('home.fileError.open')?.click();
    expect(opened).toBe(1);
    expect(app.shell.workspace.home).toBe(true);
  });

  it("shows the Project's recent work after the tools", async () => {
    app = await withHome(contribute(project({ activity: () => import('./fixtures/HomeBody.vue') })));
    const body = await waitFor('test.body');
    expect(byTestId('home.section.tools')?.compareDocumentPosition(body)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("makes Home the sidebar's first line: current while Home shows, and it opens Home", async () => {
    app = await mountTestApp();
    const tile = byTestId('shell.rail.home');
    expect(tile?.tagName).toBe('BUTTON');
    expect(tile?.textContent?.trim()).toBe('Home');
    expect(tile?.getAttribute('aria-current')).toBe('page');
    expect(tile?.className).toContain('bg-surface-3');
    expect(byTestId('shell.switcher.database')?.getAttribute('aria-current')).toBeNull();

    byTestId('shell.switcher.database')?.click();
    await settle();
    expect(app.shell.workspace.home).toBe(false);
    expect(byTestId('shell.switcher.database')?.getAttribute('aria-current')).toBe('page');
    expect(byTestId('shell.rail.home')?.getAttribute('aria-current')).toBeNull();

    byTestId('shell.rail.home')?.click();
    await settle();
    expect(app.shell.workspace.home).toBe(true);
  });

  it('goes Home with Ctrl+Alt+0 and back with Ctrl+Alt+1, even with one applet', async () => {
    app = await mountTestApp();
    key('1', 'Digit1');
    await settle();
    expect(app.shell.workspace.home).toBe(false);
    key('0', 'Digit0');
    await settle();
    expect(app.shell.workspace.home).toBe(true);
    // On Home, Go to Home is a no-op and isn't offered; the applet is.
    expect(app.shell.commands.enabled('shell.home')).toBe(false);
    const offered = app.shell.commands.paletteCommands().map((c) => c.id);
    expect(offered).not.toContain('shell.home');
    expect(offered).toContain('app.goToApplet.database');
    key('1', 'Digit1');
    await settle();
    expect(app.shell.commands.paletteCommands().map((c) => c.id)).toContain('shell.home');
  });

  it('keeps the applet mounted behind Home, so nothing is lost', async () => {
    // Review Focus 2 (unit half).
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    app.shell.tabs.open({
      type: 'fixture.note',
      title: 'n',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'kept' },
    });
    const tab = await waitFor('fixture.tab.body');
    await app.shell.commands.execute('shell.home');
    await settle();
    expect(byTestId('shell.home')).not.toBeNull();
    expect(tab.isConnected).toBe(true);
    const view = byTestId('shell.workspace')?.closest<HTMLElement>('[data-testid="shell.applet.view"]');
    // Hidden and inert, but still laid out, so its panels keep their sizes.
    expect(view?.classList.contains('invisible')).toBe(true);
    expect(view?.hasAttribute('inert')).toBe(true);
    expect(view?.style.display).not.toBe('none');
    // The status bar, the applet column's last row outside the view, too.
    const bar = byTestId('shell.statusbar');
    expect(view?.contains(bar)).toBe(false);
    expect(bar?.classList.contains('invisible')).toBe(true);
    expect(bar?.hasAttribute('inert')).toBe(true);
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle();
    expect(byTestId('fixture.tab.body')).toBe(tab);
    expect(view?.classList.contains('invisible')).toBe(false);
    expect(view?.hasAttribute('inert')).toBe(false);
    expect(byTestId('shell.statusbar')).toBe(bar);
    expect(bar?.classList.contains('invisible')).toBe(false);
    expect(bar?.hasAttribute('inert')).toBe(false);
  });
});

describe('on Home, the applet behind it', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  /** The app with a connection and one fixture tab, then Home on screen. */
  async function withTab(): Promise<{ current: TestApp; id: string }> {
    const current = await mountTestApp();
    await openConnection(current, CONNECTION_IDS.localSqlite);
    const id = current.shell.tabs.open({
      type: 'fixture.note',
      title: 'n',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'kept' },
    });
    await waitFor('fixture.tab.body');
    await current.shell.commands.execute('shell.home');
    await settle();
    return { current, id };
  }

  it('comes forward when its active tab is reopened in place (Open Anything on the table on screen)', async () => {
    const { current, id } = await withTab();
    app = current;
    const tab = current.shell.tabs.find((t) => t.id === id);
    if (!tab) throw new Error('no tab');
    current.shell.tabs.open({ ...tab, payload: { text: 'again' } }, { replaceId: id, activate: true });
    await settle();
    expect(current.shell.workspace.home).toBe(false);
  });

  it('stays behind when its active tab only changes', async () => {
    const { current, id } = await withTab();
    app = current;
    current.shell.tabs.update(id, { title: 'renamed' });
    await settle();
    expect(current.shell.workspace.home).toBe(true);
  });

  it('comes forward when a panel is opened or toggled', async () => {
    const { current } = await withTab();
    app = current;
    current.shell.panels.open('fixture.detail');
    expect(current.shell.workspace.home).toBe(false);
    await current.shell.commands.execute('shell.home');
    current.shell.panels.toggleLocation('bottom');
    expect(current.shell.workspace.home).toBe(false);
    await current.shell.commands.execute('shell.home');
    current.shell.panels.toggle('fixture.tree');
    expect(current.shell.workspace.home).toBe(false);
  });

  it("isn't the active tab commands act on", async () => {
    const { current, id } = await withTab();
    app = current;
    expect(current.shell.tabs.active()).toBeNull();
    current.shell.workspace.home = false;
    expect(current.shell.tabs.active()?.id).toBe(id);
  });

  it('gets its focus back when Home is left', async () => {
    app = await mountTestApp();
    app.shell.workspace.home = false;
    await settle();
    const button = (await waitFor('shell.welcome')).querySelector<HTMLElement>('button');
    if (!button) throw new Error('no button in the welcome view');
    button.focus();
    await app.shell.commands.execute('shell.home');
    await settle();
    // UI hunt 3 (#12): going Home by its command focuses the main landmark (Chromium also blurs the button that turned
    // inert; happy-dom doesn't).
    expect(document.activeElement).toBe(document.querySelector('main'));
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle();
    expect(document.activeElement).toBe(button);
  });
});

describe('the native menu', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  const goToHome = (model: MenuModel | undefined): boolean | undefined => {
    const find = (items: MenuModelItem[]): MenuModelItem | undefined =>
      items
        .flatMap((item) => (item.type === 'submenu' ? [item, ...item.items] : [item]))
        .find((item) => item.type === 'command' && item.commandId === 'shell.home');
    const item = model?.menus.flatMap((menu) => (find(menu.items) ? [find(menu.items)] : []))[0];
    return item?.type === 'command' ? item.enabled : undefined;
  };

  it("follows Home even when no context key changes (Go to Home's enabled state)", async () => {
    app = await mountTestApp();
    const models: MenuModel[] = [];
    app.shell.platform.setMenuModel = (model) => void models.push(model);
    app.shell.workspace.home = false;
    await settle(150);
    expect(goToHome(models.at(-1))).toBe(true);
    app.shell.workspace.home = true;
    await settle(150);
    expect(goToHome(models.at(-1))).toBe(false);
  });
});
