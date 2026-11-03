import type {
  CORE_METHODS,
  DeployProjectSection,
  DeployRunSummary,
  DeployTarget,
  Project,
  ResultOf,
  SuiteError,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { deploys, reasonOf, tryCore } from '../composables/context';

// The window's Project as deploy targets (deploy applet design §4.1 "Sidebar"): its environments, each with its linked
// Server, what stops it and its last run, and the recipe as the project file has it. Kept current by projects.changed
// and deploy.run.changed (broadcast, so every window's sidebar follows every run).

export type RecipeState = ResultOf<typeof CORE_METHODS, 'deploy.recipe.get'>;

const isRecipeNotApproved = (error: SuiteError): boolean =>
  error.code === 'DEPLOY_TARGET_INVALID' && reasonOf(error) === 'recipeNotApproved';

export const useTargetsStore = defineStore('deploy.targets', () => {
  const workspace = useWorkspaceStore();
  const settings = useSettingsStore();
  const project = shallowRef<Project | null>(null);
  const recipe = shallowRef<RecipeState | null>(null);
  const targets = shallowRef<DeployTarget[]>([]);
  const loaded = shallowRef(false);
  /** Why the last load failed, until one succeeds: the workbench shows it with Retry instead of a blank pane. */
  const loadError = shallowRef<SuiteError | null>(null);

  /** The window's Project, while Projects are on (as the code and sites applets read it). */
  const projectId = computed(() =>
    settings.settings['labs.projects'] ? (workspace.activeProject?.projectId ?? null) : null,
  );

  const target = (environmentKey: string | null): DeployTarget | null =>
    targets.value.find((t) => t.environmentKey === environmentKey) ?? null;
  const environment = (environmentKey: string | null) =>
    project.value?.environments.find((env) => env.key === environmentKey) ?? null;

  // A newer load wins over a slower older one (the Project changed while it loaded).
  let asked = 0;
  async function refresh(): Promise<void> {
    const mine = (asked += 1);
    const id = projectId.value;
    if (id === null) {
      project.value = null;
      recipe.value = null;
      targets.value = [];
      loaded.value = true;
      return;
    }
    const { core } = deploys();
    const loadedAll = await tryCore(
      'deploy.error.load',
      () =>
        Promise.all([
          core.projects.get({ projectId: id }),
          core.deploy.recipe.get({ projectId: id }),
          core.deploy.targets.list({ projectId: id }),
        ]),
      (error) => {
        if (mine === asked) loadError.value = error;
        return false;
      },
    );
    if (mine !== asked) return;
    if (loadedAll) {
      [project.value, recipe.value, targets.value] = loadedAll;
      loadError.value = null;
    }
    loaded.value = true;
  }

  /** A run changed: its environment's last run follows, without a reload. */
  function patchRun(run: DeployRunSummary): void {
    if (run.projectId !== projectId.value) return;
    targets.value = targets.value.map((t) => {
      if (t.environmentKey !== run.environmentKey) return t;
      const last = t.lastRun;
      const newer = last === null || last.deployId === run.deployId || run.startedAt >= last.startedAt;
      return newer ? { ...t, lastRun: run } : t;
    });
  }

  /** Main's "Run a program?" box for the environment's recipe (review of #147); true once approved. */
  async function approveRecipe(environmentKey: string): Promise<boolean> {
    const id = projectId.value;
    if (id === null) return false;
    const done = await tryCore('deploy.error.approveRecipe', async () => {
      await deploys().core.deploy.recipe.approve({ projectId: id, environmentKey });
      return true;
    });
    await refresh();
    return done === true;
  }

  /**
   * Runs a call that needs the recipe approved (deploy.start, deploy.rollback, deploy.smoke.run): refused
   * `recipeNotApproved`, it shows main's box once and, approved, tries again.
   */
  async function withApprovedRecipe<T>(
    environmentKey: string,
    title: string,
    call: () => Promise<T>,
  ): Promise<T | undefined> {
    let needsApproval = false;
    const first = await tryCore(title, call, (error) => (needsApproval = isRecipeNotApproved(error)));
    if (!needsApproval) return first;
    if (!(await approveRecipe(environmentKey))) return undefined;
    return tryCore(title, call);
  }

  /** Starts prepare (deploy.start); resolves the new run's id. */
  async function start(environmentKey: string, ref?: string): Promise<string | undefined> {
    const id = projectId.value;
    if (id === null) return undefined;
    const started = await withApprovedRecipe(environmentKey, 'deploy.error.start', () =>
      deploys().core.deploy.start({ projectId: id, environmentKey, ...(ref ? { ref } : {}) }),
    );
    return started?.deployId;
  }

  /**
   * Rolls back to a kept release (one Server), or undoes a whole deploy on every Server it ran on (Roll back all,
   * deploy Phase 2 plan §3.7).
   */
  async function rollback(
    environmentKey: string,
    to: { releaseId: string } | { undoDeployId: string },
  ): Promise<string | undefined> {
    const id = projectId.value;
    if (id === null) return undefined;
    const started = await withApprovedRecipe(environmentKey, 'deploy.error.rollback', () =>
      deploys().core.deploy.rollback({ projectId: id, environmentKey, ...to }),
    );
    return started?.deployId;
  }

  /**
   * Runs the recipe's smoke checks against a deploy's live release (deploy Phase 4 plan §3.1.2); resolves the run's id.
   * The checks are in the recipe's approval, so a recipe this machine hasn't allowed asks main's box first.
   */
  async function smoke(environmentKey: string, deployId: string): Promise<string | undefined> {
    const started = await withApprovedRecipe(environmentKey, 'deploy.error.smokeRun', () =>
      deploys().core.deploy.smoke.run({ deployId }),
    );
    return started?.smokeRunId;
  }

  async function suggest(): Promise<DeployProjectSection | undefined> {
    const id = projectId.value;
    if (id === null) return undefined;
    return tryCore('deploy.error.suggest', () => deploys().core.deploy.recipe.suggest({ projectId: id }));
  }

  /**
   * Writes the `deploy` key. A Project without a project file asks to write one first (as the code applet's targets
   * do). True once saved.
   */
  async function saveRecipe(section: DeployProjectSection): Promise<boolean> {
    const id = projectId.value;
    if (id === null) return false;
    const ctx = deploys();
    const save = async () => {
      await ctx.core.deploy.recipe.save({ projectId: id, section });
      return true;
    };
    let noFile = false;
    let saved = await tryCore(
      'deploy.error.save',
      save,
      (error) => (noFile = reasonOf(error) === 'noProjectFile'),
    );
    if (noFile) {
      const write = await ctx.dialogs.confirm({
        title: ctx.i18n.t('deploy.recipe.noFile.title'),
        message: ctx.i18n.t('deploy.recipe.noFile.message'),
        confirmLabel: ctx.i18n.t('deploy.recipe.noFile.confirm'),
      });
      if (!write) return false;
      const written = await tryCore('deploy.error.writeFile', () =>
        ctx.core.projects.writeFile({ projectId: id }),
      );
      if (written) saved = await tryCore('deploy.error.save', save);
    }
    await refresh();
    return saved === true;
  }

  function listen(ctx: FeatureContext): () => void {
    void refresh();
    const offs = [
      watch(projectId, () => void refresh()),
      ctx.core.on('projects.changed', ({ projectId: changed }) => {
        if (changed === projectId.value) void refresh();
      }),
      ctx.core.on('deploy.run.changed', ({ run }) => patchRun(run)),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return {
    projectId,
    project,
    recipe,
    targets,
    loaded,
    loadError,
    target,
    environment,
    refresh,
    approveRecipe,
    start,
    rollback,
    smoke,
    suggest,
    saveRecipe,
    listen,
  };
});
