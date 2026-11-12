import type { Site } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { draftRecord } from '#core/applets/sites/records';
import { siteUrlResolver } from '#core/applets/sites/targets';
import type { SiteRecord } from '#core/store/types';

// Review Phase 3 plan §3.1.1: `review`'s window opens a branch site at the address the site serves on, the one sites
// shows (its router URL, else the direct one), which `sites` gives by site id without `review` importing it.

const record = (id: string): SiteRecord => ({ ...draftRecord(`/code/${id}`), id });

function resolver(urls: Record<string, string | null>) {
  const records = new Map(Object.keys(urls).map((id) => [id, record(id)]));
  const viewed: string[] = [];
  const resolve = siteUrlResolver({
    store: { sites: { get: (id) => records.get(id) ?? null } },
    view: (found) => {
      viewed.push(found.id);
      return Promise.resolve({ url: urls[found.id] ?? null } as Site);
    },
  });
  return { resolve, viewed };
}

describe('a site’s serving URL', () => {
  it('is the URL the site’s view shows while it serves', async () => {
    const { resolve } = resolver({ feature: 'http://feature.shop.localhost:8180' });
    expect(await resolve('feature')).toBe('http://feature.shop.localhost:8180');
  });

  it('is null for a site that doesn’t serve, and for an unknown site, which it never views', async () => {
    const { resolve, viewed } = resolver({ stopped: null });
    expect(await resolve('stopped')).toBeNull();
    expect(await resolve('gone')).toBeNull();
    expect(viewed).toEqual(['stopped']);
  });
});
