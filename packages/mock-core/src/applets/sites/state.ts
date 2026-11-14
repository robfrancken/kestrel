import { SiteSchema } from '@suite/contracts';

import { projectFileAt } from '#mock-core/runtime/projects';
import type { MockAppletSetup } from '#mock-core/runtime/state';
import { SEED_SITES, SHOP_RECIPE, SITE_IDS } from './fixtures';
import { assignPorts } from './sites';
import { startProcesses } from './supervise';
import { siteView, sitesOf, SITES_SLICE, type SiteRecord } from './store';
import { seedSiteSnapshots } from './snapshots';

// The sites applet's persisted slice: the site records, restored from storage on a reload (stopped, as after a quit
// with sites.stopOnQuit on), else the `sites` scenario's sites, which start running, with a recipe in shop's project
// file (local sites design §4.3). Registers how a sites/site link resolves.

const SiteListSchema = SiteSchema.array();

const recordOf = (site: (typeof SiteListSchema)['_output'][number]): SiteRecord => ({
  id: site.id,
  name: site.name,
  slug: site.slug,
  rootPath: site.rootPath,
  projectId: site.projectId,
  environmentKey: site.environmentKey,
  phpSetting: site.php.setting,
  processes: Object.fromEntries(
    site.processes.map((process) => [
      process.key,
      {
        enabled: process.enabled,
        preferredPort: process.preferredPort,
        // The user's own command (§10.1) round-trips as the argv the view showed.
        ...(process.origin === 'personal' ? { run: process.argv, port: process.readiness === 'port' } : {}),
      },
    ]),
  ),
  branch: site.branch,
});

const setupSites: MockAppletSetup = (mock) => {
  const store = sitesOf(mock);
  mock.linkTargets.set('sites/site', (targetId) => {
    const record = store.records.get(targetId);
    return record && { name: record.name };
  });
  mock.siteFacts = (siteId) => {
    const record = store.records.get(siteId);
    if (!record) return undefined;
    return {
      slug: record.slug,
      kind: siteView(mock, record).kind,
      mainSiteId: record.branch?.mainSiteId ?? null,
    };
  };
  // A personal command is kept as the user wrote it ({php} unfilled), so a reload gives back the same approval key.
  const saved = mock.appletSlice(SITES_SLICE, SiteListSchema, () =>
    [...store.records.values()].map((record) => {
      const site = siteView(mock, record);
      return {
        ...site,
        processes: site.processes.map((process) => ({
          ...process,
          argv: (process.origin === 'personal' && record.processes[process.key]?.run) || process.argv,
        })),
      };
    }),
  );
  if (saved) {
    for (const site of saved) store.records.set(site.id, recordOf(site));
    return;
  }
  if (!mock.scenario.sites) return;
  const shop = SEED_SITES.find((seed) => seed.id === SITE_IDS.shop);
  const shopFile = shop ? projectFileAt(mock, shop.rootPath) : null;
  // shop's fixture file has an empty `sites` section; the scenario fills it.
  if (shop && shopFile?.state === 'ok' && JSON.stringify(shopFile.file['sites'] ?? {}) === '{}')
    mock.projectFiles.set(shop.rootPath, { ...shopFile.file, sites: structuredClone(SHOP_RECIPE) });
  for (const seed of SEED_SITES) {
    const record: SiteRecord = {
      id: seed.id,
      name: seed.name,
      slug: seed.slug,
      rootPath: seed.rootPath,
      projectId: seed.projectId,
      environmentKey: seed.environmentKey,
      phpSetting: '',
      processes: {},
      branch: structuredClone(seed.branch),
    };
    store.records.set(record.id, record);
    assignPorts(mock, record);
    if (seed.projectId !== null && seed.environmentKey !== null && seed.branch === null)
      mock.projectLinks.push({
        projectId: seed.projectId,
        environmentKey: seed.environmentKey,
        applet: 'sites',
        kind: 'site',
        targetId: seed.id,
      });
  }
  for (const seed of SEED_SITES) {
    const record = store.records.get(seed.id);
    if (seed.running && record) startProcesses(mock, record);
  }
  seedSiteSnapshots(mock);
};

export default setupSites;
