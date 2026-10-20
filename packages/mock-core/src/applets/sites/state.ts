import { SiteSchema } from '@suite/contracts';

import type { MockAppletSetup } from '#mock-core/runtime/state';
import { SEED_SITES } from './fixtures';
import { assignPorts } from './sites';
import { startProcesses } from './supervise';
import { siteView, sitesOf, SITES_SLICE, type SiteRecord } from './store';

// The sites applet's persisted slice: the site records, restored from storage on a reload (stopped, as after a quit
// with sites.stopOnQuit on), else the `sites` scenario's sites, which start running. Registers how a sites/site link
// resolves.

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
      { enabled: process.enabled, preferredPort: process.preferredPort },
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
  const saved = mock.appletSlice(SITES_SLICE, SiteListSchema, () =>
    [...store.records.values()].map((record) => siteView(mock, record)),
  );
  if (saved) {
    for (const site of saved) store.records.set(site.id, recordOf(site));
    return;
  }
  if (!mock.scenario.sites) return;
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
};

export default setupSites;
