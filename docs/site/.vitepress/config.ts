import { appletName, appletTitle, brand, withBrand } from '@suite/brand';
import { iconSvg } from '@suite/brand/icon';
import { defineConfig } from 'vitepress';

import { BUILT_APPLETS } from './applets';
import { brandData, brandIcon, brandPageData, brandPlugin, ICON_FILE } from './brand-plugin';

// The docs site (WP 3.5). Every name comes from @suite/brand; pages write {brand} and {applet.<id>} (see brand-plugin.ts).
// DOCS_BASE is the path the site is served under: '/<repo>/' on GitHub Pages, '/' on a custom domain.
const base = process.env['DOCS_BASE'] ?? '/';

// An applet's sidebar ends with the suite pages it relies on, so a reader can reach them without leaving it.
const SUITE_LINKS = {
  text: brand.name,
  collapsed: true,
  items: [
    { text: 'Home', link: '/guide/home' },
    { text: 'Projects and environments', link: '/guide/projects' },
    { text: 'The safety ladder', link: '/guide/safety' },
    { text: 'Settings and themes', link: '/guide/settings' },
    { text: 'Keyboard shortcuts', link: '/shortcuts' },
  ],
};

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
      { text: 'Guide', link: '/getting-started', activeMatch: '^/(getting-started|guide/)' },
      ...BUILT_APPLETS.map((id) => ({ text: appletName(id), link: `/${id}/`, activeMatch: `^/${id}/` })),
      { text: 'Shortcuts', link: '/shortcuts' },
      { text: 'FAQ', link: '/faq' },
      { text: 'Contributing', link: '/contributing/architecture' },
    ],
    // One sidebar per section: the suite (everything outside the others), each built applet, and contributing.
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
            { text: 'Maintaining the driver registry', link: '/contributing/driver-registry' },
            { text: 'Translating', link: '/contributing/translating' },
            { text: 'Releases', link: '/contributing/release' },
          ],
        },
      ],
      '/database/': [
        {
          text: appletTitle('database'),
          items: [
            { text: 'Overview', link: '/database/' },
            { text: 'Connections and SSH', link: '/database/connections' },
            { text: 'Cloud tunnels and sign-in', link: '/database/cloud-connections' },
            { text: 'Navigation', link: '/database/navigation' },
            { text: 'Data grid and editing', link: '/database/data-grid' },
            { text: 'SQL editor', link: '/database/sql-editor' },
            { text: 'Query parameters', link: '/database/query-parameters' },
            { text: 'Query plans', link: '/database/query-plans' },
            { text: 'Charts', link: '/database/charts' },
            { text: 'Snippets', link: '/database/snippets' },
            { text: 'SQL files', link: '/database/sql-files' },
            { text: 'History and saved queries', link: '/database/history' },
            { text: 'Structure', link: '/database/structure' },
            { text: 'ER diagrams', link: '/database/er-diagrams' },
            { text: 'Schema diff', link: '/database/schema-diff' },
            { text: 'Import, export and backup', link: '/database/import-export-backup' },
            { text: 'Snapshots', link: '/database/snapshots' },
            { text: 'Masked clones', link: '/database/masked-clones' },
            { text: 'Server activity', link: '/database/server-activity' },
            { text: 'Users and privileges', link: '/database/users' },
            { text: 'Community drivers', link: '/database/drivers' },
            { text: 'Safe mode', link: '/database/safety' },
          ],
        },
        {
          text: withBrand('Switching to {brand}'),
          items: [
            { text: 'From TablePlus', link: '/database/migrate/tableplus' },
            { text: 'From DBeaver', link: '/database/migrate/dbeaver' },
            { text: 'From Beekeeper Studio', link: '/database/migrate/beekeeper-studio' },
            { text: 'From Sequel Ace', link: '/database/migrate/sequel-ace' },
          ],
        },
        SUITE_LINKS,
      ],
      '/code/': [
        {
          text: appletTitle('code'),
          items: [
            { text: 'Overview', link: '/code/' },
            { text: 'Scratchpads', link: '/code/scratchpads' },
            { text: 'Runs and their output', link: '/code/runs' },
            { text: 'The query lens', link: '/code/query-lens' },
            { text: 'Targets', link: '/code/targets' },
          ],
        },
        SUITE_LINKS,
      ],
      '/sites/': [
        {
          text: appletTitle('sites'),
          items: [
            { text: 'Overview', link: '/sites/' },
            { text: 'Adding a site', link: '/sites/adding' },
            { text: 'Running a site', link: '/sites/running' },
            { text: 'PHP and Node', link: '/sites/php-and-node' },
            { text: 'The recipe', link: '/sites/recipe' },
            { text: 'Run branch', link: '/sites/branches' },
            { text: 'Snapshots', link: '/sites/snapshots' },
            { text: 'Services', link: '/sites/services' },
            { text: '.test names and HTTPS', link: '/sites/test-and-https' },
            { text: 'Sharing a site', link: '/sites/sharing' },
            { text: 'Compare with the server', link: '/sites/parity' },
            { text: 'Simple mode, idle sites and worktrees', link: '/sites/simple-mode' },
            { text: 'The request inspector', link: '/sites/requests' },
          ],
        },
        SUITE_LINKS,
      ],
      '/review/': [
        {
          text: appletTitle('review'),
          items: [
            { text: 'Overview', link: '/review/' },
            { text: 'Signing in to GitHub', link: '/review/accounts' },
            { text: 'GitLab', link: '/review/gitlab' },
            { text: 'Pull requests', link: '/review/pull-requests' },
            { text: 'Testing a pull request', link: '/review/testing' },
            { text: 'Checklists', link: '/review/checklists' },
            { text: 'Screenshots', link: '/review/evidence' },
            { text: 'Findings', link: '/review/findings' },
            { text: 'The review window', link: '/review/review-window' },
            { text: 'Exploratory sessions', link: '/review/exploratory' },
            { text: 'Modes and roles', link: '/review/modes' },
            { text: 'Signing off', link: '/review/signing-off' },
            { text: 'Home, notifications and links', link: '/review/links' },
            { text: 'The deploy gate', link: '/review/deploy-gate' },
          ],
        },
        SUITE_LINKS,
      ],
      '/deploy/': [
        {
          text: appletTitle('deploy'),
          items: [
            { text: 'Overview', link: '/deploy/' },
            { text: 'Targets', link: '/deploy/targets' },
            { text: 'The recipe', link: '/deploy/recipe' },
            { text: 'Uploading the code', link: '/deploy/upload' },
            { text: 'Deploying', link: '/deploy/deploying' },
            { text: 'Releases and rollback', link: '/deploy/releases' },
            { text: 'Smoke checks', link: '/deploy/smoke-checks' },
            { text: 'Logs', link: '/deploy/logs' },
            { text: 'Push-to-deploy', link: '/deploy/push-to-deploy' },
            { text: 'Several Servers', link: '/deploy/several-servers' },
            { text: '.env and the deploy key', link: '/deploy/environment' },
            { text: 'The Server page', link: '/deploy/servers' },
            { text: 'Sites, PHP and TLS', link: '/deploy/sites' },
            { text: 'Services', link: '/deploy/services' },
            { text: 'Workers and cron', link: '/deploy/workers-and-cron' },
            { text: 'The firewall', link: '/deploy/firewall' },
            { text: 'Backups', link: '/deploy/backups' },
            { text: 'Heartbeats', link: '/deploy/heartbeats' },
            { text: 'The security audit', link: '/deploy/audit' },
            { text: 'Provisioning', link: '/deploy/provisioning' },
          ],
        },
        SUITE_LINKS,
      ],
      '/monitor/': [
        {
          text: appletTitle('monitor'),
          items: [
            { text: 'Overview', link: '/monitor/' },
            { text: 'Watch a server', link: '/monitor/watching' },
            { text: 'Health', link: '/monitor/health' },
            { text: 'Services', link: '/monitor/services' },
            { text: 'Logs', link: '/monitor/logs' },
            { text: 'Errors', link: '/monitor/errors' },
            { text: 'Updates', link: '/monitor/updates' },
            { text: 'Security', link: '/monitor/security' },
            { text: 'Dependencies', link: '/monitor/dependencies' },
            { text: 'End of life', link: '/monitor/end-of-life' },
            { text: 'Hardening', link: '/monitor/hardening' },
            { text: 'Certificates', link: '/monitor/certificates' },
            { text: 'Vulnerability and end-of-life data', link: '/monitor/data' },
            { text: 'Alerts and notifications', link: '/monitor/alerts' },
            { text: 'Privacy', link: '/monitor/privacy' },
            { text: 'Stop watching', link: '/monitor/stop-watching' },
          ],
        },
        SUITE_LINKS,
      ],
      '/': [
        {
          text: 'Start',
          items: [
            { text: 'Install', link: '/install' },
            { text: 'Getting started', link: '/getting-started' },
            { text: 'Try every tool in 15 minutes', link: '/guide/tour' },
          ],
        },
        {
          text: brand.name,
          items: [
            { text: 'Home', link: '/guide/home' },
            { text: 'The window', link: '/guide/window' },
            { text: 'Command palette and keyboard', link: '/guide/command-palette' },
            { text: 'Projects and environments', link: '/guide/projects' },
            { text: 'Servers', link: '/guide/servers' },
            { text: 'The safety ladder', link: '/guide/safety' },
            { text: 'AI in the editor', link: '/guide/ai' },
            { text: 'Coding agents (MCP)', link: '/guide/mcp' },
            { text: 'Settings and themes', link: '/guide/settings' },
            { text: 'Sync', link: '/guide/sync' },
            { text: 'Keyboard shortcuts', link: '/shortcuts' },
          ],
        },
        {
          text: 'Applets',
          items: BUILT_APPLETS.map((id) => ({ text: appletTitle(id), link: `/${id}/` })),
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
