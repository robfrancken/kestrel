import { afterEach, describe, expect, it } from 'vitest';

import { useManagerUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  mountSites,
  showSites,
  SITE_IDS,
  textOf,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Board OutSites v2: under No project the sites applet opens on its list, a grid of site cards; each opens its site,
// and the sidebar's All sites comes back.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the list of sites', () => {
  it('opens on a card per site under No project, each with its state and its one action', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    await waitFor('sites.list');
    expect(byTestId('sites.header')).toBeNull();
    expect(textOf('sites.list.count')).toBe('2 sites');
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid^="sites.list.site."]')].filter(
      (card) => card.dataset['testid']?.split('.').length === 4,
    );
    expect(cards.map((card) => card.dataset['testid'])).toEqual([
      `sites.list.site.${SITE_IDS.api}`,
      `sites.list.site.${SITE_IDS.blog}`,
    ]);
    await until(() => textOf(`sites.list.site.${SITE_IDS.api}.state`) === 'Crashed', 15_000);
    expect(textOf(`sites.list.site.${SITE_IDS.api}`)).toContain('crashed');
    expect(textOf(`sites.list.site.${SITE_IDS.api}.action`)).toBe('See why');
    expect(textOf(`sites.list.site.${SITE_IDS.blog}.state`)).toBe('Stopped');
    expect(textOf(`sites.list.site.${SITE_IDS.blog}.action`)).toBe('Start site');
  });

  // Hunt 7, one fact once: the badge says Running or Stopped; the footer says when it last ran, or nothing.
  it('says a card’s state once, in its badge', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    const card = `sites.list.site.${SITE_IDS.blog}`;
    const times = (word: string): number => textOf(card).split(word).length - 1;
    await until(() => textOf(`${card}.state`) === 'Stopped');
    expect(times('Stopped')).toBe(1);
    await click(`${card}.action`);
    await until(() => textOf(`${card}.state`) === 'Running');
    expect(times('Running')).toBe(1);
    expect(textOf(`${card}.action`)).toBe('Open in browser');
  });

  // UI polish 2026-12-24: a site that is restarting has nothing for the footer, so the card draws no empty ruled line.
  it('leaves the footer off a card with nothing to say', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    const card = `sites.list.site.${SITE_IDS.api}`;
    await until(() => textOf(`${card}.state`) === 'Restarting');
    expect(byTestId(`${card}.footer`)).toBeNull();
    await until(() => textOf(`${card}.state`) === 'Crashed', 15_000);
    expect(byTestId(`${card}.footer`)).not.toBeNull();
    expect(byTestId(`sites.list.site.${SITE_IDS.blog}.footer`)).not.toBeNull();
  });

  it('opens a site from its card, and comes back from the sidebar', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    await click(`sites.list.site.${SITE_IDS.blog}.open`);
    await until(() => textOf('sites.header.name') === 'blog');
    expect(byTestId('sites.list')).toBeNull();
    await click('sites.sidebar.all');
    await waitFor('sites.list');
    expect(byTestId('sites.sidebar.all')).toBeNull();
  });

  it("shows a crashed site's log from See why", async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    await until(() => textOf(`sites.list.site.${SITE_IDS.api}.action`) === 'See why', 15_000);
    await click(`sites.list.site.${SITE_IDS.api}.action`);
    await until(() => textOf('sites.header.name') === 'api');
    expect(useManagerUiStore().tab).toBe('logs');
  });

  it('says idle sites sleep, while they do', async () => {
    app = await mountSites({ project: null, settings: { 'sites.idleMinutes': 30 } });
    await showSites(app);
    await waitFor('sites.list.idle');
    expect(textOf('sites.list.idle')).toBe('Idle sites sleep after 30 min and wake on the next request.');
  });

  it('still opens on the Project’s site with a Project', async () => {
    app = await mountSites();
    await showSites(app);
    await waitFor('sites.header');
    expect(byTestId('sites.list')).toBeNull();
  });
});
