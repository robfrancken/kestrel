import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  menuItem,
  mountSites,
  openMenu,
  settle,
  showSites,
  SITE_IDS,
  textOf,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// B7 (2.72.0): a site's ··· menu makes a {applet.database} connection from its `.env`: the hand-off
// database.connectionFromEnv opens the database applet's form, filled by the core, and saves nothing.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('New database connection from .env', () => {
  it('opens the database applet’s form, filled from the shown site’s .env', async () => {
    app = await mountSites();
    await showSites(app);
    await menuItem('sites.header.connectionFromEnv');
    await waitFor('connections.form.fromEnv');
    expect(app.shell.workspace.activeApplet).toBe('database');
    expect((byTestId('connections.form.field.database') as HTMLInputElement).value).toBe('shop');
    expect(
      (await app.mock.createClient().connections.list()).connections.some((c) => c.name === 'shop'),
    ).toBe(false);
  });

  // Hunt 7 S6: a site with no .env offered it, and pressing it moved the user to the database applet to say so.
  it('isn’t offered for a site with no .env', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    byTestId(`sites.sidebar.site.${SITE_IDS.blog}`)!.click();
    await until(() => textOf('sites.header.name') === 'blog');
    await settle(100);
    await openMenu();
    await waitFor('sites.header.openFolder');
    expect(byTestId('sites.header.connectionFromEnv')).toBeNull();
    expect(app.shell.workspace.activeApplet).toBe('sites');
  });
});
