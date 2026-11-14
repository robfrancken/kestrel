import { withBrand } from '@suite/brand';
import type { RouterPages } from '@suite/egress';

// The router's own pages (sites Phase 2 plan §3.2): what a browser gets for an address with no site, a stopped site,
// a site that doesn't answer, and (Phase 3) a share's visitor without its key. The router serves them as static HTML and never echoes the request's Host into them.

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
    // A suspended site still starting after the wait (Phase 3 plan §3.6): the page reloads every 2 s.
    starting: {
      title: 'This site is starting',
      body: 'It was paused after a while without visits, and is starting again. This page reloads by itself.',
    },
    // A share's visitor without its key (Phase 3 plan §3.4): nothing of the request is echoed.
    denied: {
      title: 'This link needs its share key',
      body: 'Open the full link you were given, or ask the person sharing this site for it again.',
    },
  };
}
