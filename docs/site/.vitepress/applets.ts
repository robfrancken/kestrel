import type { BrandAppletId } from '@suite/brand';

// The applets with a section of their own (/<id>/), and the screenshot their entry on the home page shows, once there
// is one. The home page lists brand.json's other applets as coming later; the config gives each built one a sidebar.
export const APPLET_SECTIONS: Partial<Record<BrandAppletId, { screenshot?: string; caption?: string }>> = {
  database: { screenshot: 'database-start', caption: 'The start page' },
  code: { screenshot: 'code-run', caption: 'A run, on the Result tab' },
  sites: {},
  review: {},
  deploy: {},
  // Monitor applet design §5 (WP 16.8): its guide, before its screenshots.
  monitor: {},
};

export const BUILT_APPLETS = Object.keys(APPLET_SECTIONS) as BrandAppletId[];
