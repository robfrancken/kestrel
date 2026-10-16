import { brand } from '@suite/brand';
import type { MenuModel, MenuModelItem } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';

import { createHomeSections, leaveHomeOnActivation } from '../home';
import { useWorkspaceStore } from '../stores/workspace';
import { defineFeature, type HomeSectionDefinition } from '../types';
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

// Home (home design §2): the sections features contribute, and the window's start screen.

const section = (id: string, order: number): HomeSectionDefinition => ({
  id,
  order,
  title: `test.${id}`,
  component: () => Promise.resolve({ render: () => null }),
});

describe('the Home contribution point', () => {
  it('lists sections by order, then id', () => {
    const home = createHomeSections();
    home.section(section('servers', 30));
    home.section(section('projects', 10));
    home.section(section('alpha', 30));
    expect(home.list.map((s) => s.id)).toEqual(['projects', 'alpha', 'servers']);
  });

  it('refuses a duplicate id, naming it', () => {
    const home = createHomeSections();
    home.section(section('projects', 10));
    expect(() => home.section(section('projects', 20))).toThrow(/projects/);
  });

  it('refuses an id that cannot be a test id', () => {
    const home = createHomeSections();
    expect(() => home.section(section('Recent activity', 40))).toThrow(/Recent activity/);
  });

  it('removes a section with the function it returns', () => {
    const home = createHomeSections();
    const remove = home.section(section('projects', 10));
    home.section(section('databases', 20));
    remove();
    expect(home.list.map((s) => s.id)).toEqual(['databases']);
    // The id is free again.
    home.section(section('projects', 10));
    expect(home.list.map((s) => s.id)).toEqual(['projects', 'databases']);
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
    bucket.activeTabId = 't1';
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

  it('gives features a way to add sections', async () => {
    app = await mountTestApp();
    const remove = app.shell.featureContext.home.section(section('projects', 10));
    expect(app.shell.home.list.map((s) => s.id)).toEqual(['projects']);
    remove();
    expect(app.shell.home.list).toEqual([]);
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
  const catalog = {
    test: {
      projects: 'Projects',
      databases: 'Databases',
      hidden: 'Hidden',
      none: 'No databases yet',
      add: 'Add',
    },
  };

  /** Mounts the app with sections a test feature adds in its setup. */
  const withSections = (sections: HomeSectionDefinition[]) =>
    mountTestApp({
      features: [
        fixtureFeature,
        defineFeature({
          id: 'sections',
          setup: (ctx) => {
            const removes = sections.map((s) => ctx.home.section(s));
            return () => removes.forEach((remove) => remove());
          },
        }),
      ],
      catalogs: [fixtureCatalog, catalog],
    });

  it('is the start screen: the main region and its heading say Home, the breadcrumb names the product', async () => {
    app = await mountTestApp();
    expect(byTestId('shell.home')).not.toBeNull();
    expect(document.querySelector('main')?.getAttribute('aria-label')).toBe('Home');
    expect(byTestId('shell.home')?.querySelector('h1')?.textContent).toBe('Home');
    expect(byTestId('shell.titlebar.crumb.home')?.textContent?.trim()).toBe(brand.name);
    expect(byTestId('shell.titlebar.crumb.applet')).toBeNull();
  });

  it('shows the sections in order, each with its heading, and skips one whose when() is false', async () => {
    app = await withSections([
      {
        ...section('databases', 20),
        title: 'test.databases',
        component: () => import('./fixtures/HomeBody.vue'),
      },
      {
        ...section('projects', 10),
        title: 'test.projects',
        component: () => import('./fixtures/HomeBody.vue'),
      },
      { ...section('hidden', 5), title: 'test.hidden', when: () => false },
    ]);
    await waitFor('test.body');
    await settle();
    expect(document.querySelectorAll('[data-testid="test.body"]')).toHaveLength(2);
    const sections = [...document.querySelectorAll('[data-testid^="home.section."]')].filter((el) =>
      /^home\.section\.[a-z-]+$/.test(el.getAttribute('data-testid') ?? ''),
    );
    expect(sections.map((el) => el.getAttribute('data-testid'))).toEqual([
      'home.section.projects',
      'home.section.databases',
    ]);
    expect(sections.map((el) => el.querySelector('h2')?.textContent)).toEqual(['Projects', 'Databases']);
    expect(byTestId('home.section.projects')?.getAttribute('aria-labelledby')).toBe(
      byTestId('home.section.projects')?.querySelector('h2')?.id,
    );
  });

  it("shows an empty section's line and keeps its action", async () => {
    const runs: string[] = [];
    app = await withSections([
      {
        ...section('projects', 10),
        title: 'test.projects',
        component: () => import('./fixtures/HomeBody.vue'),
      },
      {
        ...section('databases', 20),
        title: 'test.databases',
        empty: () => true,
        emptyText: 'test.none',
        action: { label: 'test.add', run: () => void runs.push('add') },
      },
    ]);
    await waitFor('test.body');
    expect(byTestId('home.section.databases.empty')?.textContent).toBe('No databases yet');
    const action = byTestId('home.action.databases');
    expect(action?.textContent?.trim()).toBe('Add');
    action?.click();
    await settle();
    expect(runs).toEqual(['add']);
  });

  it('shows one sentence and one action when every section is empty', async () => {
    const created: string[] = [];
    app = await withSections([{ ...section('databases', 20), empty: () => true }]);
    expect(byTestId('home.empty')).not.toBeNull();
    expect(byTestId('home.section.databases')).toBeNull();
    // Without connections.new there is nothing to offer.
    expect(byTestId('home.empty')?.querySelector('[data-testid="shared.emptyState.action"]')).toBeNull();
    app.unmount();
    app = await mountTestApp({
      features: [
        fixtureFeature,
        defineFeature({
          id: 'connections',
          commands: [{ id: 'connections.new', title: 'test.add', run: () => void created.push('new') }],
          setup: (ctx) => ctx.home.section({ ...section('databases', 20), empty: () => true }),
        }),
      ],
      catalogs: [fixtureCatalog, catalog],
    });
    const action = byTestId('home.empty')?.querySelector<HTMLElement>(
      '[data-testid="shared.emptyState.action"]',
    );
    expect(action?.textContent?.trim()).toBe('Add a database connection');
    action?.click();
    await settle();
    expect(created).toEqual(['new']);
  });

  it('leaves Home through navigateAway', async () => {
    app = await withSections([
      { ...section('projects', 10), component: () => import('./fixtures/HomeAway.vue') },
    ]);
    (await waitFor('test.away')).click();
    await settle();
    expect(app.shell.workspace.home).toBe(false);
    expect(byTestId('shell.home')).toBeNull();
  });

  it('makes the mark the Home tile: current while Home shows, and it opens Home', async () => {
    app = await mountTestApp();
    const tile = byTestId('shell.rail.home');
    expect(tile?.tagName).toBe('BUTTON');
    expect(tile?.getAttribute('aria-label')).toBe('Home');
    expect(tile?.getAttribute('aria-current')).toBe('page');
    expect(tile?.className).toContain('bg-accent-soft');
    expect(tile?.querySelector('[data-testid="shell.rail.marker"]')).not.toBeNull();
    expect(tile?.querySelector('[data-testid="shell.rail.mark"]')).not.toBeNull();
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
    await app.shell.commands.execute('app.switchApplet', { appletId: 'database' });
    await settle();
    expect(byTestId('fixture.tab.body')).toBe(tab);
    expect(view?.classList.contains('invisible')).toBe(false);
    expect(view?.hasAttribute('inert')).toBe(false);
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
    // Chromium blurs an element that turns inert; happy-dom doesn't.
    button.blur();
    expect(document.activeElement).toBe(document.body);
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
