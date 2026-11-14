import { existsSync } from 'node:fs';

import {
  MONITOR_PROJECT_IGNORES_MAX,
  MonitorProjectSectionSchema,
  suiteError,
  type MonitorProjectIgnore,
} from '@suite/contracts';

import { readProjectFile, writeProjectFileSection } from '#core/projects/file';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import type { CoreServices } from '#core/services';
import { monitorInternals } from '../instance';
import { openFeedsCache } from './cache';
import { createOsvFeeds, registerOsvFeeds } from './feeds';
import { createDumps } from './offline';
import { createOsvClient } from './osv/client';
import { createVulnsService, type VulnsService } from './service';
import { openProjectVulnsStore, projectVulnsPath, type VulnsStore } from './store';

// The vulnerability service of a core (monitor applet design §4.6, §4.15; WP 16.11): created by its first use, on the
// monitor service's watched Servers, and closed with the core. Its feeds' egress rules follow the settings from the
// start; the setting guard moves them when the settings change.

const SECTION = 'monitor';
const instances = new WeakMap<CoreServices, VulnsService>();

export function vulnsService(core: CoreServices): VulnsService {
  const existing = instances.get(core);
  if (existing) return existing;
  const monitor = monitorInternals(core);
  const settings = () => core.store.settings.get();
  const now = () => Date.now();
  const feeds = createOsvFeeds(runtimeInternals(core).egress, settings);
  registerOsvFeeds(core.store, feeds);
  feeds.sync(settings());
  const cache = openFeedsCache(core.paths.dataDir);
  const projectStores = new Map<string, VulnsStore & { close(): void }>();

  const projectRoot = (projectId: string): string => {
    const project = core.store.projects.get(projectId);
    if (!project) throw suiteError('NOT_FOUND', `No Project ${projectId}`);
    return project.rootPath;
  };
  const projectStore = (projectId: string): VulnsStore => {
    projectRoot(projectId);
    let store = projectStores.get(projectId);
    if (!store) {
      store = openProjectVulnsStore(core.paths.dataDir, projectId);
      projectStores.set(projectId, store);
    }
    return store;
  };
  /** The project file's `monitor` key, parsed; none when the file or the key is missing or invalid. */
  const section = async (projectId: string) => {
    const read = await readProjectFile(projectRoot(projectId));
    if (read.state !== 'ok') return null;
    const parsed = MonitorProjectSectionSchema.safeParse(
      (read.file as Record<string, unknown>)[SECTION] ?? {},
    );
    return parsed.success ? parsed.data : null;
  };

  const service = createVulnsService({
    cache,
    client: createOsvClient({ fetch: feeds.fetchFor('osv'), now }),
    dumps: createDumps({
      fetch: feeds.fetchFor('osvDumps'),
      cache,
      dataDir: core.paths.dataDir,
      now,
      yieldTo: () => new Promise((resolve) => setImmediate(resolve)),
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
      project: projectStore,
      // Only Projects a scan has written findings for: listing never creates a file.
      projects: () =>
        core.store.projects
          .list()
          .filter(
            (project) =>
              projectStores.has(project.id) || existsSync(projectVulnsPath(core.paths.dataDir, project.id)),
          )
          .map((project) => ({ projectId: project.id, store: projectStore(project.id) })),
      linkedProject: (serverId) => monitor.linksOf(serverId)[0]?.projectId ?? null,
      teamIgnores: async (projectId) => (await section(projectId))?.ignore ?? [],
      async writeTeamIgnores(projectId, change) {
        const current = (await section(projectId)) ?? {};
        const ignore: MonitorProjectIgnore[] = change(current.ignore ?? []);
        if (ignore.length > MONITOR_PROJECT_IGNORES_MAX)
          throw suiteError(
            'INVALID_INPUT',
            `The project file holds at most ${MONITOR_PROJECT_IGNORES_MAX} ignores`,
          );
        const next = MonitorProjectSectionSchema.safeParse({ ...current, ignore });
        if (!next.success)
          throw suiteError('INVALID_INPUT', "The project file's monitor key wouldn't be valid");
        await writeProjectFileSection(projectRoot(projectId), SECTION, next.data);
      },
    },
  });
  instances.set(core, service);
  onLifecycle(core, {
    close: () => {
      cache.close();
      for (const store of projectStores.values()) store.close();
    },
  });
  return service;
}
