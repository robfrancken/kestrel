import { DEPLOY_RECENT_RUNS_MAX, type DeployRunSummary, type Project } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import type { FeatureContext } from '#app/shell/types';

// The newest runs for Home's row (deploy Phase 2 plan §3.9, DEPLOY-20; UI design pass §3): this machine's twenty newest
// runs across Projects (deploy.runs.recent), with the Projects they belong to for their environments' names. A run that changes reads
// them again, at most once a second. With labs.projects off it calls nothing in projects.* (suite integration §4.5).

export const RECENT_LIMIT = DEPLOY_RECENT_RUNS_MAX;
const REFRESH_MS = 1000;

export const useRecentDeploysStore = defineStore('deploy.recent', () => {
  const runs = shallowRef<DeployRunSummary[]>([]);
  const projects = shallowRef<ReadonlyMap<string, Project>>(new Map());

  function listen(ctx: FeatureContext): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const readRuns = async (): Promise<void> => {
      const found = await ctx.core.deploy.runs.recent({ limit: RECENT_LIMIT }).catch(() => null);
      if (found) runs.value = found.runs;
    };
    const readProjects = async (): Promise<void> => {
      if (!useSettingsStore().settings['labs.projects']) return;
      const found = await ctx.core.projects.list().catch(() => null);
      if (found) projects.value = new Map(found.map((project) => [project.id, project]));
    };
    const soon = (): void => {
      timer ??= setTimeout(() => {
        timer = null;
        void readRuns();
      }, REFRESH_MS);
    };
    void readRuns();
    void readProjects();
    const offs = [
      ctx.core.on('deploy.run.changed', soon),
      ctx.core.on('projects.changed', () => void readProjects()),
    ];
    return () => {
      for (const off of offs) off();
      if (timer !== null) clearTimeout(timer);
    };
  }

  return { runs, projects, listen };
});
