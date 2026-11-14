import { MONITOR_INVENTORY_PAGE_MAX, type MonitorInventoryItem } from '@suite/contracts';

import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices } from '#core/services';
import { monitorSection, writeMonitorIgnores } from '../projects';
import type { MonitorInternals } from '../service';
import type { ScansStore } from '../store';
import { openFeedsCache } from './cache';
import { createOsvFeeds, osvFeedOn } from './feeds';
import { projectKey, type FixFacts } from './findings';
import { createDumps } from './offline';
import { createOsvClient } from './osv/client';
import { createVulnsService, type VulnsService } from './service';

// The vulnerability service of a core (monitor applet design §4.6, §4.15; WP 16.11), built beside the monitor service
// (instance.ts) on its watched Servers and its Projects' scans. It holds no egress rule: each run of OSV requests has
// its own (feeds.ts).

/** Every package of a target's last inventory, page by page. */
function everyItem(scans: ScansStore): MonitorInventoryItem[] {
  const items: MonitorInventoryItem[] = [];
  for (let after: number | undefined; ;) {
    const page = scans.inventory({ after, limit: MONITOR_INVENTORY_PAGE_MAX });
    items.push(...page.items);
    if (page.after === null) return items;
    after = page.after;
  }
}

export function createVulnsFor(core: CoreServices, monitor: MonitorInternals): VulnsService {
  const settings = () => core.store.settings.get();
  const now = () => Date.now();
  const feeds = createOsvFeeds(runtimeInternals(core).egress, settings);
  const cache = openFeedsCache(core.paths.dataDir);

  const linkedProject = (serverId: string): string | null => monitor.linksOf(serverId)[0]?.projectId ?? null;

  /** A Server's pending updates, and its linked Project's lockfile versions as that Project's last scan read them. */
  function fixFacts(target: { serverId: string } | { projectId: string }): FixFacts {
    if (!('serverId' in target)) return {};
    const store = monitor.runtime(target.serverId).store;
    const projectId = linkedProject(target.serverId);
    const project = projectId === null ? null : monitor.scans({ projectId });
    const pending = new Map(store.pendingUpdates().map((update) => [update.name, update.to]));
    return {
      pending,
      // A distro whose records don't name the fixing binaries (Debian): the binary named as its source package
      // (openssl, curl, sudo…) stands for it; a fix only another binary ships reads "not in the archive yet".
      pendingBySource: pending,
      projectVersions: new Map(
        (project ? everyItem(project) : []).map((item) => [
          projectKey(item.package.ecosystem, item.package.name),
          item.package.version,
        ]),
      ),
    };
  }

  return createVulnsService({
    feeds,
    endOfLife: monitor.deps.eol.feed,
    cache,
    client: createOsvClient({ text: feeds.text }),
    dumps: createDumps({
      download: feeds.download,
      cache,
      dataDir: core.paths.dataDir,
      now,
      yieldTo: () => new Promise((resolve) => setImmediate(resolve)),
      enabled: () => osvFeedOn(settings()) === 'osvDumps',
    }),
    settings,
    now,
    targets: {
      server: (serverId) => monitor.runtime(serverId).store,
      servers: () =>
        [...monitor.watched.values()].map((watched) => ({
          serverId: watched.serverId,
          store: watched.store,
        })),
      project: (projectId) => monitor.scans({ projectId }),
      projects: () =>
        core.store.projects.list().flatMap((project) => {
          const store = monitor.scans({ projectId: project.id });
          return store ? [{ projectId: project.id, store }] : [];
        }),
      linkedProject,
      fixFacts,
      // As the core reads the key everywhere: the folder's file, or its last valid copy while it's invalid.
      teamIgnores: async (projectId) => {
        const section = await monitorSection(core.store, projectId);
        return section === null || section === 'invalid' ? [] : (section.ignore ?? []);
      },
      writeTeamIgnores: (projectId, change) => writeMonitorIgnores(core.store, projectId, change),
    },
  });
}
