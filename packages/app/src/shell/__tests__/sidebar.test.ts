import { appletDescriptor, appletName } from '@suite/brand';
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';

import databaseApplet from '#app/applets/database/applet';
import sitesApplet from '#app/applets/sites/applet';
import { defineFeature } from '../types';
import { fixtureCatalog, fixtureFeature } from './fixtures/everything';
import { byTestId, mountTestApp, settle, type TestApp } from './harness';

// The app's sidebar (UI design pass §1.1, UI-1): the icon rail with words. Home, then each applet by what it does (its
// descriptor alone, in plain words; the name shows in the title bar), then Search, features' bottom items (Notifications, UI-10) and Settings; a soft grey fill on the current
// line; icons only below 900 px.

/** Resizes happy-dom's window; its media queries follow. */
const viewport = (width: number): void =>
  (
    window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }
  ).happyDOM.setViewport({ width, height: 768 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  viewport(1024);
});

const settingsFeature = defineFeature({
  id: 'settings-test',
  commands: [{ id: 'settings.open', title: 'shell.switcher.settings', run: () => undefined }],
  pages: [
    {
      id: 'settings',
      title: 'shell.switcher.settings',
      component: () => Promise.resolve({ render: () => null }),
    },
  ],
});
/** A feature's line in the bottom group, which says whether the sidebar is collapsed. */
const bottomFeature = defineFeature({
  id: 'bottom-test',
  sidebarItems: [
    {
      id: 'bottom-test.item',
      order: 10,
      group: 'bottom',
      component: () =>
        Promise.resolve({
          props: { collapsed: Boolean },
          setup: (props: { collapsed: boolean }) => () =>
            h('button', { 'data-testid': 'bottom-test.item', 'data-collapsed': String(props.collapsed) }),
        }),
    },
  ],
});
const mount = (features = [fixtureFeature, settingsFeature]): Promise<TestApp> =>
  mountTestApp({
    applets: [databaseApplet, sitesApplet],
    features,
    catalogs: [fixtureCatalog],
  });
const lines = (): string[] =>
  [...(byTestId('shell.switcher')?.querySelectorAll('button') ?? [])].map(
    (b) => b.getAttribute('data-testid') ?? '',
  );

describe('the sidebar', () => {
  it('lists Home, each applet by what it does, then Search and Settings', async () => {
    app = await mount();
    expect(byTestId('shell.switcher')?.tagName).toBe('NAV');
    expect(lines()).toEqual([
      'shell.rail.home',
      'shell.switcher.database',
      'shell.switcher.sites',
      'shell.nav.search',
      'shell.switcher.settings',
    ]);
    const database = byTestId('shell.switcher.database');
    // The descriptor alone, in the line's own text colour: no name, no second grey. It is the accessible name too.
    expect(database?.textContent?.trim()).toBe(appletDescriptor('database'));
    expect(database?.textContent).not.toContain(appletName('database'));
    expect(database?.querySelector('.text-text-3')).toBeNull();
    expect(database?.hasAttribute('aria-label')).toBe(false);
    // Words from brand.json are never translated.
    expect(database?.querySelector('span[translate="no"]')?.textContent).toBe(appletDescriptor('database'));
    expect(byTestId('shell.switcher')?.hasAttribute('data-collapsed')).toBe(false);
  });

  it('puts an icon before the words on every line, 16 px in the text colour, 10 px before them', async () => {
    app = await mount();
    for (const id of lines()) {
      const line = byTestId(id);
      const icon = line?.firstElementChild;
      expect(icon?.querySelector('svg') ?? icon, id).not.toBeNull();
      expect(icon?.getAttribute('aria-hidden'), id).toBe('true');
      expect(line?.className, id).toContain('gap-[10px]');
      expect(line?.className, id).toContain('[&_svg:not([class*=size-])]:size-[16px]');
      // The words come after the icon.
      expect(line?.textContent?.trim(), id).not.toBe('');
    }
    expect(byTestId('shell.rail.mark')).not.toBeNull();
    // The selected line keeps its grey fill.
    expect(byTestId('shell.rail.home')?.className).toContain('bg-surface-3');
  });

  it('shows the same icons collapsed as wide', async () => {
    app = await mount();
    const icons = (): string[] =>
      lines().map((id) => byTestId(id)?.querySelector('svg')?.innerHTML ?? `no icon on ${id}`);
    const wide = icons();
    viewport(800);
    await settle();
    expect(byTestId('shell.switcher')?.hasAttribute('data-collapsed')).toBe(true);
    expect(icons()).toEqual(wide);
  });

  it("puts a feature's bottom item between Search and Settings", async () => {
    app = await mount([fixtureFeature, settingsFeature, bottomFeature]);
    await settle();
    expect(lines().slice(-3)).toEqual(['shell.nav.search', 'bottom-test.item', 'shell.switcher.settings']);
    expect(byTestId('bottom-test.item')?.dataset['collapsed']).toBe('false');
  });

  it('opens the palette from Search, which shows its shortcut', async () => {
    app = await mount();
    const search = byTestId('shell.nav.search');
    expect(search?.textContent).toContain('Search');
    expect(search?.querySelector('[data-testid="shared.shortcut.app.commandPalette"]')).not.toBeNull();
    search?.click();
    await settle();
    expect(app.shell.palette.value).toBe(true);
  });

  it('marks one line current: Home, else the applet, else the page', async () => {
    app = await mount();
    const current = (): string[] =>
      lines().filter((id) => byTestId(id)?.getAttribute('aria-current') === 'page');
    expect(current()).toEqual(['shell.rail.home']);
    byTestId('shell.switcher.sites')?.click();
    await settle();
    expect(current()).toEqual(['shell.switcher.sites']);
    expect(byTestId('shell.switcher.sites')?.className).toContain('bg-surface-3');
    app.shell.featureContext.pages.open('settings');
    await settle();
    expect(current()).toEqual(['shell.switcher.settings']);
    app.shell.featureContext.pages.back();
    await settle();
    expect(current()).toEqual(['shell.switcher.sites']);
  });

  it('collapses to icons below 900 px, with the same words as accessible names', async () => {
    viewport(800);
    app = await mount();
    await settle();
    const nav = byTestId('shell.switcher');
    expect(nav?.hasAttribute('data-collapsed')).toBe(true);
    expect(nav?.className).toContain('w-[56px]');
    const database = byTestId('shell.switcher.database');
    expect(database?.querySelector('svg')).not.toBeNull();
    expect(database?.textContent?.trim()).toBe('');
    // The words the wide line shows (its tooltip shows them too).
    expect(database?.getAttribute('aria-label')).toBe(appletDescriptor('database'));
    expect(byTestId('shell.rail.home')?.getAttribute('aria-label')).toBe('Home');
    expect(byTestId('shell.rail.mark')).not.toBeNull();
  });
});
