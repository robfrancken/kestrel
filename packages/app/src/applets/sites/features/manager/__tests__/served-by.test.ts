import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  mountSites,
  settle,
  showSites,
  SITE_IDS,
  textOf,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// "Also served by" (local sites design §10.3, WP 13.8): another tool that serves the site's folder, as sites.detect
// finds it, on one quiet line under the address. Its URL opens in the browser through the platform's checked opener;
// {brand} never starts, stops or edits the other tool.

describe('Also served by', () => {
  let app: TestApp;
  afterEach(() => app.unmount());

  it('names the other tool and opens its URL in the browser', async () => {
    app = await mountSites();
    await showSites(app);
    byTestId(`sites.sidebar.site.${SITE_IDS.shop}`)!.click();
    await waitFor('sites.header.servedBy.herd');
    expect(textOf('sites.header.servedBy.herd')).toBe('Also served by Herd at http://shop.test');

    const open = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
    byTestId('sites.header.servedBy.herd.url')!.click();
    await until(() => open.mock.calls.length > 0);
    expect(open).toHaveBeenCalledWith('http://shop.test');
  });

  it('says nothing for a folder no other tool serves', async () => {
    // The site is in no Project, so it shows under No project (UI-19).
    app = await mountSites({ project: null });
    await showSites(app);
    byTestId(`sites.sidebar.site.${SITE_IDS.blog}`)!.click();
    // blog is a plain PHP site, which shows no kind chip: wait for its name.
    await until(() => textOf('sites.header.name') === 'blog');
    await waitFor('sites.overview');
    await settle(100);
    expect(byTestId('sites.header.servedBy')).toBeNull();
  });
});
