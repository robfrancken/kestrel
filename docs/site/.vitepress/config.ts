import { brand, withBrand } from '@suite/brand';
import { iconSvg } from '@suite/brand/icon';
import { defineConfig } from 'vitepress';

import { brandData, brandIcon, brandPageData, brandPlugin, ICON_FILE } from './brand-plugin';

// The docs site (WP 3.5). Every name comes from @suite/brand; pages write {brand} and {applet.<id>} (see brand-plugin.ts).
// DOCS_BASE is the path the site is served under: '/<repo>/' on GitHub Pages, '/' on a custom domain.
const base = process.env['DOCS_BASE'] ?? '/';

export default defineConfig({
  title: brand.name,
  description: withBrand('{brand}: free, open-source desktop developer tools for macOS, Windows and Linux.'),
  base,
  lang: 'en-GB',
  cleanUrls: true,
  lastUpdated: false,
  // Outside .vitepress so ESLint (which lints dot-folders) skips the pre-bundled dependencies.
  cacheDir: 'node_modules/.vitepress-cache',
  srcExclude: ['**/README.md', '__tests__/**', 'scripts/**', '.toy-driver/**'],
  markdown: {
    config: (md) => {
      md.use(brandPlugin, { brand });
    },
  },
  // The app icon (brand.json's `icon`) as the nav bar logo and the favicon, at <base>logo.svg (brand-plugin.ts).
  head: [['link', { rel: 'icon', type: 'image/svg+xml', href: `${base}${ICON_FILE}` }]],
  vite: { plugins: [brandData(brand), brandIcon(iconSvg(brand.icon, { size: 256 }), base)] },
  transformPageData: (pageData) => brandPageData(pageData, brand),
  themeConfig: {
    logo: `/${ICON_FILE}`,
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: brand.website }],
    nav: [
      { text: 'Install', link: '/install' },
      { text: 'Guide', link: '/getting-started' },
      { text: 'Shortcuts', link: '/shortcuts' },
      { text: 'FAQ', link: '/faq' },
      { text: 'Contributing', link: '/contributing/architecture' },
    ],
    sidebar: {
      '/contributing/': [
        {
          text: 'Contributing',
          items: [
            { text: 'Architecture', link: '/contributing/architecture' },
            { text: 'Development setup', link: '/contributing/setup' },
            { text: 'Work packages', link: '/contributing/work-packages' },
            { text: 'Writing a feature', link: '/contributing/writing-a-feature' },
            { text: 'Writing a driver', link: '/contributing/driver-guide' },
            { text: 'Releases', link: '/contributing/release' },
          ],
        },
      ],
      '/': [
        {
          text: 'Start',
          items: [
            { text: 'Install', link: '/install' },
            { text: 'Getting started', link: '/getting-started' },
          ],
        },
        {
          text: 'User guide',
          items: [
            { text: 'Home', link: '/guide/home' },
            { text: 'Connections and SSH', link: '/guide/connections-and-ssh' },
            { text: 'Navigation', link: '/guide/navigation' },
            { text: 'Data grid and editing', link: '/guide/data-grid' },
            { text: 'SQL editor', link: '/guide/sql-editor' },
            { text: 'Structure', link: '/guide/structure' },
            { text: 'Safety', link: '/guide/safety' },
            { text: 'Import, export and backup', link: '/guide/import-export-backup' },
            { text: 'Settings', link: '/guide/settings' },
            { text: 'Keyboard shortcuts', link: '/shortcuts' },
          ],
        },
        {
          text: withBrand('Switching to {brand}'),
          items: [
            { text: 'From TablePlus', link: '/migrate/tableplus' },
            { text: 'From DBeaver', link: '/migrate/dbeaver' },
            { text: 'From Beekeeper Studio', link: '/migrate/beekeeper-studio' },
            { text: 'From Sequel Ace', link: '/migrate/sequel-ace' },
          ],
        },
        {
          text: 'Help',
          items: [
            { text: 'FAQ', link: '/faq' },
            { text: 'Troubleshooting', link: '/troubleshooting' },
          ],
        },
      ],
    },
    footer: { message: withBrand('{brand} is free and open source, under the MIT licence.') },
  },
});
