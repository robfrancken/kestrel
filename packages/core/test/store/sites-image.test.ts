import { describe, expect, it } from 'vitest';

import type { SiteImageRecord, SiteRecordDraft } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// Image sites (2.73.0; migration 036): a site's image, kept as JSON beside its record, and null for any other site.

const draft: SiteRecordDraft = {
  name: 'pr-42-image',
  slug: 'pr-42-image-shop',
  rootPath: '/projects/shop',
  projectId: null,
  environmentKey: null,
  phpSetting: '',
  processes: {},
  branch: null,
};

const image: SiteImageRecord = {
  reference: 'ghcr.io/acme/shop',
  digest: `sha256:${'ab'.repeat(32)}`,
  pulledAt: null,
  pullRequest: 42,
  slug: 'pr-42-image',
  mainSiteId: 'site-main',
  container: 'suite-image-x',
  hostPort: 41_234,
};

describe.each(STORES)('%s store: an image site', (_name, make) => {
  const fixture = useStore(make);

  it('keeps the image, moves it to a new digest, and has none for any other site', () => {
    const { store } = fixture;
    const plain = store.sites.insert(draft);
    expect(plain.image ?? null).toBeNull();
    const site = store.sites.insert({ ...draft, image });
    expect(store.sites.get(site.id)?.image).toEqual(image);
    const moved = { ...image, digest: `sha256:${'cd'.repeat(32)}`, pulledAt: '2026-11-14T10:00:00.000Z' };
    store.sites.update(site.id, { image: moved });
    expect(store.sites.get(site.id)?.image).toEqual(moved);
    store.sites.update(site.id, { name: 'renamed' });
    expect(store.sites.get(site.id)?.image).toEqual(moved);
  });
});
