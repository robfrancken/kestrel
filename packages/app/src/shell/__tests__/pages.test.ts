import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';

import { buildRegistry } from '../registry';
import { defineFeature, type FeatureContext, type PageDefinition } from '../types';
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

// Pages (UI design pass §1.6, UI-1): a feature's full page in the main area, in front of Home or the applet, with a
// way back to where you were.

const PageView = defineComponent({
  props: { params: { type: null, default: undefined } },
  setup: (props) => () => h('div', { 'data-testid': 'test.page' }, JSON.stringify(props.params ?? null)),
});
const page: PageDefinition = {
  id: 'somewhere',
  title: 'pagesTest.title',
  component: () => Promise.resolve(PageView),
};
/** A page whose code arrives only when `arrive` is called. */
let arrive: () => void = () => undefined;
const slowPage: PageDefinition = {
  id: 'slow',
  title: 'pagesTest.title',
  component: () =>
    new Promise((resolve) => {
      arrive = () => resolve(PageView);
    }),
};
let ctx: FeatureContext | null = null;
const pagesFeature = defineFeature({
  id: 'pages-test',
  pages: [page, slowPage],
  setup: (context) => {
    ctx = context;
  },
});
const catalog = { pagesTest: { title: 'Somewhere else' } };

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  ctx = null;
});

const mount = async (): Promise<TestApp> => {
  const mounted = await mountTestApp({
    features: [fixtureFeature, pagesFeature],
    catalogs: [fixtureCatalog, catalog],
  });
  return mounted;
};
const pages = (): FeatureContext['pages'] => {
  if (!ctx) throw new Error('not set up');
  return ctx.pages;
};

describe('the page contribution point', () => {
  it('refuses two pages with one id, naming both features', () => {
    expect(() =>
      buildRegistry([
        defineFeature({ id: 'one', pages: [page] }),
        defineFeature({ id: 'two', pages: [page] }),
      ]),
    ).toThrow(/page "somewhere" in "one" and "two"/);
  });
});

describe('pages', () => {
  it('shows the page in front of the applet, with its params, and goes back to the applet', async () => {
    app = await mount();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    app.shell.workspace.home = false;
    await settle();
    pages().open('somewhere', { section: 'grid' });
    await settle();
    expect((await waitFor('test.page')).textContent).toBe('{"section":"grid"}');
    expect(pages().current()).toEqual({ id: 'somewhere', params: { section: 'grid' } });
    expect(byTestId('shell.page')?.closest('main')?.getAttribute('aria-label')).toBe('Somewhere else');
    // The applet stays laid out behind it, hidden and inert, as behind Home.
    const view = byTestId('shell.applet.view');
    expect(view?.hasAttribute('inert')).toBe(true);
    expect(view?.className).toContain('invisible');
    expect(app.shell.featureContext.tabs.active()).toBeNull();

    pages().back();
    await settle();
    expect(byTestId('shell.page')).toBeNull();
    expect(pages().current()).toBeNull();
    expect(byTestId('shell.applet.view')?.hasAttribute('inert')).toBe(false);
    expect(app.shell.workspace.home).toBe(false);
  });

  it('goes back to Home when it opened from Home', async () => {
    app = await mount();
    expect(app.shell.workspace.home).toBe(true);
    pages().open('somewhere');
    await settle();
    expect(await waitFor('test.page')).not.toBeNull();
    expect(byTestId('shell.home')).toBeNull();
    pages().back();
    await settle();
    expect(await waitFor('shell.home')).not.toBeNull();
  });

  it('closes when the sidebar goes to Home or an applet', async () => {
    app = await mount();
    pages().open('somewhere');
    await settle();
    byTestId('shell.switcher.database')?.click();
    await settle();
    expect(pages().current()).toBeNull();
    expect(app.shell.workspace.home).toBe(false);

    pages().open('somewhere');
    await settle();
    byTestId('shell.rail.home')?.click();
    await settle();
    expect(pages().current()).toBeNull();
    expect(app.shell.workspace.home).toBe(true);
  });

  it('steps aside when a connection comes to the front behind it', async () => {
    app = await mount();
    pages().open('somewhere');
    await settle();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await settle();
    expect(pages().current()).toBeNull();
  });

  it('refuses a page no feature registered, and is never saved with the workspace', async () => {
    app = await mount();
    expect(() => pages().open('nowhere')).toThrow(/nowhere/);
    pages().open('somewhere');
    expect(Object.keys(app.shell.workspace.snapshot())).not.toContain('page');
  });
});

// The polish pass (2026-12-24): a page whose code is still loading shows its rows' shape (board PatLoading), not a blank
// panel, and then the page.
describe('a page while its code loads', () => {
  it('shows the loading rows, then the page', async () => {
    app = await mount();
    pages().open('slow');
    await waitFor('shell.loading');
    expect(byTestId('shell.page')?.querySelector('[data-slot="loading-rows"]')).not.toBeNull();
    arrive();
    await waitFor('test.page');
    expect(byTestId('shell.loading')).toBeNull();
  });
});
