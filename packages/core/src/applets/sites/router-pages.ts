import { withBrand } from '@suite/brand';
import type { RouterPages } from '@suite/egress';

// The router's own pages (sites Phase 2 plan §3.2): what a browser gets for an address with no site, a stopped site
// and a site that doesn't answer. The router serves them as static HTML and never echoes the request's Host into them.

export function routerPages(): RouterPages {
  return {
    unknown: {
      title: 'No site at this address',
      body: withBrand('{brand} runs no site with this name. Check the address in {applet.sites}.'),
    },
    stopped: {
      title: 'This site is stopped',
      body: withBrand('Start it in {applet.sites}, then reload this page.'),
      linkText: withBrand('Open it in {brand}'),
    },
    unreachable: {
      title: 'This site isn’t answering',
      body: 'It is starting, or it stopped running. Its log says which.',
      linkText: withBrand('Open it in {brand}'),
    },
  };
}
