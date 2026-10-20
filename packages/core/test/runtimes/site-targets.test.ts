import { afterEach, describe, expect, it } from 'vitest';

import { registerSiteTargets, resolveSiteTarget, type SiteTarget } from '#core/runtimes/site-targets';

// Local sites design §6.3: how `code` reaches a site's PHP and folder without importing `sites`.

const target: SiteTarget = {
  php: { binary: '/opt/homebrew/bin/php', version: '8.4.3' },
  cwd: '/Users/ada/Code/shop',
  env: { APP_ENV: 'local' },
};

const unregisters: Array<() => void> = [];
afterEach(() => unregisters.splice(0).forEach((unregister) => unregister()));

describe('site targets', () => {
  it('answers null while no resolver is registered', async () => {
    expect(await resolveSiteTarget({ siteId: 'shop' })).toBeNull();
    expect(await resolveSiteTarget({ projectId: 'p1', environmentKey: 'local' })).toBeNull();
  });

  it('asks the registered resolver, by site id or by Project environment', async () => {
    unregisters.push(
      registerSiteTargets((query) =>
        Promise.resolve(
          ('siteId' in query ? query.siteId === 'shop' : query.environmentKey === 'local') ? target : null,
        ),
      ),
    );
    expect(await resolveSiteTarget({ siteId: 'shop' })).toEqual(target);
    expect(await resolveSiteTarget({ siteId: 'blog' })).toBeNull();
    expect(await resolveSiteTarget({ projectId: 'p1', environmentKey: 'local' })).toEqual(target);
  });

  it('asks each resolver in turn until one answers', async () => {
    unregisters.push(registerSiteTargets(() => Promise.resolve(null)));
    unregisters.push(registerSiteTargets(() => Promise.resolve(target)));
    expect(await resolveSiteTarget({ siteId: 'shop' })).toEqual(target);
  });

  it('answers null again once the resolver is unregistered', async () => {
    const unregister = registerSiteTargets(() => Promise.resolve(target));
    expect(await resolveSiteTarget({ siteId: 'shop' })).toEqual(target);
    unregister();
    unregister();
    expect(await resolveSiteTarget({ siteId: 'shop' })).toBeNull();
  });
});
