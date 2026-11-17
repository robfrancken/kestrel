import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';

import databaseApplet from '#app/applets/database/applet';
import { defineFeature } from '../types';
import { fixtureCatalog, fixtureFeature } from './fixtures/everything';
import { labsApplet, labsCatalog, labsFeature } from './fixtures/labs';
import { byTestId, CONNECTION_IDS, mountTestApp, openConnection, settle, type TestApp } from './harness';

// UI hunt 3: where keyboard focus goes when the focused tab closes (#3), what app shortcuts do while a modal dialog is
// open (#5), and where focus lands after a screen switch by keyboard (#12).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const key = (k: string, extra: Partial<KeyboardEventInit> & { code?: string } = {}): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
};
// Mod is Ctrl in happy-dom (its user agent isn't a Mac).
const closeTabKey = (): void => key('w', { code: 'KeyW', ctrlKey: true });
const ctrlAlt = (k: string): void => key(k, { code: `Digit${k}`, ctrlKey: true, altKey: true });

const note = (a: TestApp, text: string): string =>
  a.shell.tabs.open({
    type: 'fixture.note',
    title: text,
    connectionId: CONNECTION_IDS.localSqlite,
    pinned: false,
    payload: { text },
  });
const tabElement = (id: string): HTMLElement | null => byTestId(`shell.tab.${id}`);
const main = (): HTMLElement | null => document.querySelector('main');

const probePage = defineFeature({
  id: 'probe',
  pages: [
    {
      id: 'probe',
      title: 'probe.page',
      component: () =>
        Promise.resolve(
          defineComponent(() => () => h('button', { 'data-testid': 'probe.page.button' }, 'x')),
        ),
    },
  ],
});

describe('closing the focused tab (#3)', () => {
  it('moves focus to the tab that comes to the front, then to the pane’s content when none is left', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const first = note(app, 'a');
    const second = note(app, 'b');
    await settle();
    tabElement(second)?.focus();
    expect(document.activeElement).toBe(tabElement(second));

    closeTabKey();
    await settle();
    expect(app.shell.workspace.tabs.map((tab) => tab.id)).toEqual([first]);
    expect(document.activeElement).toBe(tabElement(first));

    closeTabKey();
    await settle();
    expect(app.shell.workspace.tabs).toEqual([]);
    expect(document.activeElement).toBe(byTestId('shell.tabContent'));
  });

  it('leaves focus alone when the closed tab didn’t have it', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const first = note(app, 'a');
    note(app, 'b');
    await settle();
    const outside = byTestId('shell.switcher.database') ?? document.body;
    outside.focus();
    closeTabKey();
    await settle();
    expect(app.shell.workspace.tabs.map((tab) => tab.id)).toEqual([first]);
    expect(document.activeElement).toBe(outside);
  });
});

describe('app shortcuts while a modal dialog is open (#5)', () => {
  it('holds them back until the dialog closes; Escape still closes it', async () => {
    app = await mountTestApp();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    note(app, 'a');
    await settle();
    const answer = app.shell.dialogs.confirm({
      title: 'Discard?',
      message: 'Unsaved.',
      confirmLabel: 'Discard',
    });
    await settle(10);
    expect(document.querySelector('[data-slot="alert-dialog-content"][data-state="open"]')).not.toBeNull();

    closeTabKey();
    await settle();
    expect(app.shell.workspace.tabs).toHaveLength(1);

    key('Escape', { code: 'Escape' });
    await expect(answer).resolves.toBe(false);
    await settle(10);
    closeTabKey();
    await settle();
    expect(app.shell.workspace.tabs).toHaveLength(0);
  });
});

describe('switching screens by keyboard (#12)', () => {
  async function withLabs(): Promise<TestApp> {
    const mounted = await mountTestApp({
      applets: [databaseApplet, labsApplet],
      features: [fixtureFeature, labsFeature, probePage],
      catalogs: [fixtureCatalog, labsCatalog],
    });
    mounted.shell.workspace.home = false;
    await openConnection(mounted, CONNECTION_IDS.localSqlite);
    return mounted;
  }

  it('focuses the new screen’s main content, and restores the last focused element on coming back', async () => {
    app = await withLabs();
    const id = note(app, 'a');
    await settle();
    tabElement(id)?.focus();

    ctrlAlt('0');
    await settle();
    expect(app.shell.workspace.home).toBe(true);
    expect(document.activeElement).toBe(main());

    ctrlAlt('1');
    await settle();
    expect(app.shell.workspace.home).toBe(false);
    expect(document.activeElement).toBe(tabElement(id));

    ctrlAlt('2');
    await settle();
    expect(app.shell.workspace.activeApplet).toBe(labsApplet.id);
    expect(document.activeElement).toBe(main());
  });

  it('leaves focus where it is when the shortcut doesn’t change the screen', async () => {
    app = await withLabs();
    const id = note(app, 'a');
    await settle();
    tabElement(id)?.focus();
    ctrlAlt('1');
    await settle();
    expect(document.activeElement).toBe(tabElement(id));
  });

  it('going back from a page restores the focus it had before', async () => {
    app = await withLabs();
    const id = note(app, 'a');
    await settle();
    tabElement(id)?.focus();
    app.shell.featureContext.pages.open('probe');
    await settle();
    byTestId('probe.page.button')?.focus();
    app.shell.featureContext.pages.back();
    await settle();
    expect(app.shell.workspace.page).toBeNull();
    expect(document.activeElement).toBe(tabElement(id));
  });
});
