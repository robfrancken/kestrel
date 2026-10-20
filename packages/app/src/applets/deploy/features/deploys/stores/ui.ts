import { DEPLOY_ID_PATTERN, ENVIRONMENT_KEY_PATTERN, type DeployProjectSection } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import { DEFAULT_LAYOUT, useWorkspaceStore } from '#app/shell/stores/workspace';
import { useTargetsStore } from './targets';

// What the window shows (deploy applet design §4.1): the environment picked in the sidebar and its sub-tab, or the run
// opened over it, saved in the window's `applets.deploy.data`; and the Deploy sheet a hand-off opens. The shell shows a
// later applet only through its welcome view, so the design's target and run tabs are the view's two pages.

export const TARGET_TABS = ['activity', 'releases', 'recipe', 'checks'] as const;
export type TargetTab = (typeof TARGET_TABS)[number];

interface Saved {
  environmentKey: string | null;
  tab: TargetTab;
  deployId: string | null;
}

/** The saved choice, keeping only well-formed values: the data comes from disk. */
export function parseSaved(data: unknown): Saved {
  const saved = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const key = saved['environmentKey'];
  const tab = saved['tab'];
  const deployId = saved['deployId'];
  return {
    environmentKey: typeof key === 'string' && ENVIRONMENT_KEY_PATTERN.test(key) ? key : null,
    tab: (TARGET_TABS as readonly unknown[]).includes(tab) ? (tab as TargetTab) : 'activity',
    deployId: typeof deployId === 'string' && DEPLOY_ID_PATTERN.test(deployId) ? deployId : null,
  };
}

export const useDeployUiStore = defineStore('deploy.ui', () => {
  const workspace = useWorkspaceStore();
  const store = useTargetsStore();
  /** The environment the user picked; null: the window's own environment, else the first. */
  const chosenKey = shallowRef<string | null>(null);
  const tab = shallowRef<TargetTab>('activity');
  /** The run shown over the target; null: the target. */
  const runId = shallowRef<string | null>(null);
  /** The Deploy sheet (the `deploy.deploy` hand-off): it never starts a deploy on arrival. */
  const sheet = shallowRef<{ environmentKey: string; ref: string } | null>(null);
  /** Create recipe's suggestion, shown in the Recipe tab until saved. */
  const draft = shallowRef<DeployProjectSection | null>(null);
  /** The environment deploy.runChecks asked to check: its Checks tab runs them, then clears this. */
  const checksAsked = shallowRef<string | null>(null);

  const shownKey = computed((): string | null => {
    if (store.target(chosenKey.value)) return chosenKey.value;
    const own = workspace.activeProject?.environmentKey ?? null;
    if (store.target(own)) return own;
    return store.targets[0]?.environmentKey ?? null;
  });
  const shown = computed(() => store.target(shownKey.value));

  function select(environmentKey: string, show: TargetTab = 'activity'): void {
    chosenKey.value = environmentKey;
    tab.value = show;
    runId.value = null;
  }

  function openRun(deployId: string, environmentKey?: string): void {
    if (environmentKey !== undefined && store.target(environmentKey)) chosenKey.value = environmentKey;
    runId.value = deployId;
  }

  function closeRun(): void {
    runId.value = null;
  }

  function save(): void {
    const part = workspace.applets['deploy'];
    const data: Saved = { environmentKey: chosenKey.value, tab: tab.value, deployId: runId.value };
    workspace.applets = {
      ...workspace.applets,
      deploy: { layout: part?.layout ?? structuredClone(DEFAULT_LAYOUT), data },
    };
  }

  /** Restores the window's choice, then saves it as it changes. Another Project starts from its own environment. */
  function listen(): () => void {
    const restored = parseSaved(workspace.applets['deploy']?.data);
    chosenKey.value = restored.environmentKey;
    tab.value = restored.tab;
    runId.value = restored.deployId;
    const offs = [
      watch([chosenKey, tab, runId], save),
      watch(
        () => store.projectId,
        () => {
          chosenKey.value = null;
          runId.value = null;
          draft.value = null;
        },
      ),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return {
    chosenKey,
    tab,
    runId,
    sheet,
    draft,
    checksAsked,
    shownKey,
    shown,
    select,
    openRun,
    closeRun,
    listen,
  };
});
