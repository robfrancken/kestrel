import { brand } from '@suite/brand';
import { afterEach, describe, expect, it } from 'vitest';

import { CONNECTION_IDS, openConnection, type TestApp } from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import {
  byTestId,
  key,
  mountSettingsApp,
  openSettings,
  resetDocument,
  settle,
  typeInto,
  waitFor,
} from './helpers';

// WP 2.7 scope item 1: the settings view, its section list and search; scope item 6: the theme toggle.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
});

const sectionIds = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="settings.sections."]')].map((el) =>
    (el.dataset['testid'] ?? '').slice('settings.sections.'.length),
  );

describe('settings view', () => {
  it("names the page on screen in the title bar's breadcrumb (board PatTitleBar)", async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'appearance');
    const crumbs = (): string[] =>
      [
        ...(byTestId('shell.titlebar.breadcrumb')?.querySelectorAll(
          '[data-testid^="shell.titlebar.crumb."]',
        ) ?? []),
      ].map((el) => el.textContent?.trim() ?? '');
    expect(crumbs()).toEqual(['Settings', 'Appearance']);
    byTestId('settings.sections.general')?.click();
    await settle();
    expect(crumbs()).toEqual(['Settings', 'General']);
  });

  // UI design pass, "Icon tiles: only where they carry meaning": the index keeps its small icons; the page title,
  // the group headings and the rows have none.
  it('draws the v2 frame: index icons, the title and line, groups as cards, rows with no tile', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'general');
    const entry = byTestId('settings.sections.general');
    expect(entry?.getAttribute('aria-current')).toBe('page');
    expect(entry?.querySelector('svg')).not.toBeNull();
    const head = byTestId('settings.page.general');
    expect(head?.querySelector('[data-slot="icon-tile"], svg')).toBeNull();
    expect(byTestId('settings.page.description')?.textContent?.trim()).toBe('This computer');
    const section = byTestId('settings.section.general');
    const cards = section?.querySelectorAll('[data-slot="card"]') ?? [];
    expect(cards.length).toBeGreaterThan(0);
    const row = cards[0]?.querySelector('[data-slot="setting-row"]');
    expect(row).not.toBeNull();
    expect(row?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(section?.querySelector('h3 svg, h4 svg')).toBeNull();
  });

  it('lists its pages in groups: a page per suite-wide section, one per applet (UI design pass §2)', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    expect(sectionIds()).toEqual([
      'fixture.settings',
      'general',
      'appearance',
      'editor',
      'keymap',
      'protection',
      'privacy',
      'database',
    ]);
    expect(
      [...document.querySelectorAll<HTMLElement>('[data-testid^="settings.group."]')].map((el) =>
        el.textContent?.trim(),
      ),
    ).toEqual(['You', 'Safety and privacy', 'Tools']);
    // Cloud tools (order 41) sits between the connections and the grid.
    expect(byTestId('settings.sections.database')?.dataset['sections']).toBe(
      'connections cloudTools grid history',
    );
    // The first page is shown until another is picked.
    expect(byTestId('settings.section.fixture.settings')).not.toBeNull();
  });

  it('opens with Mod+, as a page in the main area, and Escape goes back (UI design pass §2)', async () => {
    app = await mountSettingsApp();
    key(',', { code: 'Comma', ctrlKey: true });
    await waitFor('settings.view');
    expect(app.shell.keymap.value.chordFor('settings.open')).toMatchObject({ ctrl: true, key: ',' });
    expect(app.shell.workspace.page?.id).toBe('settings');
    expect(byTestId('shell.page')?.contains(byTestId('settings.view'))).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    byTestId('settings.search')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await settle(50);
    expect(byTestId('settings.view')).toBeNull();
    expect(app.shell.workspace.page).toBeNull();
    expect(app.shell.context.view.focus).toBe('other');
  });

  // UI hunt 3 (#12): opened with Mod+, the page puts the focus in its search, and Escape gives the focus back to the
  // element it had in the applet behind it.
  it('focuses its search when opened with Mod+, and gives the focus back on Escape', async () => {
    app = await mountSettingsApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    app.shell.workspace.home = false;
    const id = app.shell.tabs.open({
      type: 'fixture.note',
      title: 'n',
      connectionId: CONNECTION_IDS.localSqlite,
      pinned: false,
      payload: { text: 'n' },
    });
    await settle();
    const tab = byTestId(`shell.tab.${id}`);
    tab?.focus();
    expect(document.activeElement).toBe(tab);

    key(',', { code: 'Comma', ctrlKey: true });
    await waitFor('settings.view');
    await settle();
    expect(document.activeElement).toBe(byTestId('settings.search'));

    key('Escape', { code: 'Escape' });
    await settle(50);
    expect(app.shell.workspace.page).toBeNull();
    expect(document.activeElement).toBe(tab);
  });

  it('opens at the page it is given, and switches page from the index', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'editor');
    expect(byTestId('settings.page.title')?.textContent?.trim()).toBe('Code editor');
    expect(byTestId('settings.section.editor')).not.toBeNull();
    byTestId('settings.sections.database')?.click();
    await settle();
    for (const id of ['connections', 'grid', 'history'])
      expect(byTestId(`settings.section.${id}`)).not.toBeNull();
    expect(byTestId('settings.section.editor')).toBeNull();
    expect(byTestId('settings.sections.database')?.getAttribute('aria-current')).toBe('page');
    expect(byTestId('settings.sections.editor')?.getAttribute('aria-current')).toBeNull();
  });

  it("opens at a section of an applet's page: the page, with that section highlighted", async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'grid');
    expect(byTestId('settings.sections.database')?.getAttribute('aria-current')).toBe('page');
    expect(byTestId('settings.section.grid')?.dataset['highlighted']).toBe('true');
    expect(byTestId('settings.section.connections')?.dataset['highlighted']).toBeUndefined();
    expect(byTestId('settings.page.anchors')?.textContent).toContain('On this page:');
    expect(byTestId('settings.anchor.history')?.getAttribute('href')).toBe('#settings-section-history');
  });

  // The UI polish pass (2026-12-24): {applet.sites}' and {applet.review}'s first sections share their page's id, so
  // picking the page in the index scrolled past its title and flashed that section.
  it("opens an applet's page from the index at its top, even when its first section has the page's id", async () => {
    const pageNamed = defineFeature({
      id: 'page-named',
      settingsSections: [
        { id: 'database', title: 'others.title', order: 1, applet: 'database', keys: ['grid.nullText'] },
      ],
    });
    app = await mountSettingsApp({ features: [pageNamed] });
    await openSettings(app, 'general');
    byTestId('settings.sections.database')?.click();
    await waitFor('settings.section.database');
    await settle();
    expect(byTestId('settings.sections.database')?.getAttribute('aria-current')).toBe('page');
    expect(byTestId('settings.section.database')?.dataset['highlighted']).toBeUndefined();
  });

  it('folds the rarely changed settings under a "More" line that names them', async () => {
    app = await mountSettingsApp();
    await app.shell.commands.execute('settings.open', { section: 'grid' });
    await waitFor('settings.section.grid');
    const toggle = byTestId('settings.section.grid.more.toggle');
    expect(toggle?.textContent).toContain('More: ');
    expect(toggle?.textContent).toContain('NULL text');
    expect(byTestId('settings.setting.grid.pageSize')).not.toBeNull();
    expect(byTestId('settings.setting.grid.nullText')).toBeNull();
    toggle?.click();
    await settle();
    expect(byTestId('settings.setting.grid.nullText')).not.toBeNull();
  });

  it("groups a page's settings under small headings, which a search leaves out (UI-13, board SetGeneral)", async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'general');
    const headings = (): string[] =>
      [...document.querySelectorAll<HTMLElement>('[data-testid^="settings.section.general.heading."]')].map(
        (el) => el.textContent?.trim() ?? '',
      );
    expect(headings()).toEqual([
      'Language',
      `When ${brand.name} opens`,
      'Updates',
      'Your code editor',
      'Notifications',
    ]);
    // Each heading sits right above the first row of its group.
    const heading = byTestId('settings.section.general.heading.updates.autoCheck');
    expect(heading?.nextElementSibling?.getAttribute('data-testid')).toBe(
      'settings.setting.updates.autoCheck',
    );

    await typeInto(byTestId('settings.search'), 'updates', false);
    expect(byTestId('settings.setting.updates.autoCheck')).not.toBeNull();
    expect(headings()).toEqual([]);
  });

  it('filters settings by label and by key across pages, folded ones included', async () => {
    app = await mountSettingsApp();
    await openSettings(app);
    await typeInto(byTestId('settings.search'), 'tab size', false);
    expect(byTestId('settings.setting.editor.tabSize')).not.toBeNull();
    expect(byTestId('settings.setting.appearance.theme')).toBeNull();
    expect(byTestId('settings.section.editor.more')).toBeNull();
    expect(sectionIds().filter((id) => byTestId(`settings.sections.${id}`)?.ariaCurrent)).toEqual([]);

    await typeInto(byTestId('settings.search'), 'grid.nullText', false);
    expect(byTestId('settings.setting.grid.nullText')).not.toBeNull();
    expect(byTestId('settings.section.grid')?.textContent).toContain('› Data grid');
    expect(byTestId('settings.setting.editor.tabSize')).toBeNull();

    await typeInto(byTestId('settings.search'), 'zzz-nothing', false);
    expect(byTestId('settings.search.empty')).not.toBeNull();
  });

  it('offers settings.open and app.toggleTheme in the palette; the toggle applies live', async () => {
    app = await mountSettingsApp();
    const ids = app.shell.commands.paletteCommands().map((c) => c.id);
    expect(ids).toContain('settings.open');
    expect(ids).toContain('app.toggleTheme');
    await app.shell.commands.execute('app.toggleTheme');
    await settle();
    expect(app.shell.settings.get('appearance.theme')).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    await app.shell.commands.execute('app.toggleTheme');
    await settle();
    expect(app.shell.settings.get('appearance.theme')).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
});
