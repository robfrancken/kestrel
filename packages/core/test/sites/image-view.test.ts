import { describe, expect, it } from 'vitest';

import { siteView, type SiteContext } from '#core/applets/sites/view';
import type { SiteRecord } from '#core/store/types';

// An image site's view (the review of #880): it runs no process of its own, and runs, with its URL, only while its
// container does; after a reboot or a runtime restart it reads as stopped, with no URL, until the image runs again.

const record = {
  id: 'site_1',
  name: 'pr-42-image',
  slug: 'pr-42-image-shop',
  rootPath: '/projects/shop',
  projectId: 'p1',
  environmentKey: 'local',
  phpSetting: '',
  processes: {},
  branch: null,
  image: {
    reference: 'ghcr.io/acme/shop',
    digest: `sha256:${'ab'.repeat(32)}`,
    pulledAt: '2026-11-14T10:00:00.000Z',
    pullRequest: 42,
    slug: 'pr-42-image',
    mainSiteId: 'site_main',
    container: 'x-image-site_1',
    hostPort: 47_100,
  },
  createdAt: '2026-11-14T10:00:00.000Z',
  updatedAt: '2026-11-14T10:00:00.000Z',
} satisfies SiteRecord;

// What detection says of the main site's folder doesn't matter to an image site: it runs none of its processes.
const context = {
  record,
  facts: { kind: 'laravel', docroot: 'public' },
  templates: [{ key: 'web' }],
  recipe: { read: { state: 'none' }, approval: null },
  php: null,
  node: null,
  missing: true,
} as unknown as SiteContext;

const view = (running: boolean) =>
  siteView(
    context,
    () => ({ state: 'stopped' }) as never,
    'http://pr-42-image.shop.localhost:8180',
    [],
    null,
    false,
    running,
  );

describe('an image site’s view', () => {
  it('runs, with its URL, while its container does', () => {
    expect(view(true)).toMatchObject({
      runtime: { state: 'running', processes: {} },
      processes: [],
      url: 'http://pr-42-image.shop.localhost:8180',
      directUrl: 'http://127.0.0.1:47100',
      missing: false,
      image: { reference: 'ghcr.io/acme/shop', pullRequest: 42 },
    });
  });

  it('reads as stopped, with no URL, once its container doesn’t', () => {
    expect(view(false)).toMatchObject({ runtime: { state: 'stopped' }, url: null, directUrl: null });
  });
});
