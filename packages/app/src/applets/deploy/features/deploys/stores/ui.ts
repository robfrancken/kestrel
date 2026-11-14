import {
  DEPLOY_ID_PATTERN,
  type DeployCheck,
  DeployRecordIdSchema,
  ENVIRONMENT_KEY_PATTERN,
  type DeployProjectSection,
  type ProvisionModuleId,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import { DEFAULT_LAYOUT, useWorkspaceStore } from '#app/shell/stores/workspace';
import { useTargetsStore } from './targets';

// What the window shows (deploy applet design §4.1): the environment picked in the sidebar and its sub-tab, or the run
// opened over it, or a Server's page, saved in the window's `applets.deploy.data`; and the Deploy sheet a hand-off
// opens. The shell shows a later applet only through its welcome view, so the design's target, run and Server tabs are
// the view's pages (the servers feature's tab type draws the Server's).

/**
 * The environment page's tabs, in order (UI design pass, board OrbEnv): Overview (`activity`), Releases, Recipe, Checks
 * (with the smoke checks on the live release), Logs and Push to deploy (`ci`).
 */
export const PAGE_TABS = ['activity', 'releases', 'recipe', 'checks', 'logs', 'ci'] as const;
/** Every view of an environment: its tabs, and the `.env` page its ··· menu opens (board OrbEnvFile). */
export const TARGET_TABS = [...PAGE_TABS, 'environment'] as const;
export type TargetTab = (typeof TARGET_TABS)[number];

export const isTargetTab = (value: unknown): value is TargetTab =>
  (TARGET_TABS as readonly unknown[]).includes(value);

/** A tab asked for by name (saved on disk, or a command's payload); Smoke checks became part of Checks. */
export const targetTabOf = (value: unknown): TargetTab | null =>
  value === 'smoke' ? 'checks' : isTargetTab(value) ? value : null;

/**
 * The Server page shown: at a job, at a provisioning run, or as an environment's Backups and heartbeats page (board
 * OrbBackups), which names the environment it came from for its "← <environment>".
 */
interface ServerShown {
  serverId: string;
  jobId: string | null;
  provisionId: string | null;
  /** A finding's Fix from {applet.monitor}: the Provision tab, with this module's fields set. */
  fix?: ProvisionModuleId | null;
  section?: 'backups' | null;
  from?: { environmentKey: string; name: string } | null;
}

interface Saved {
  environmentKey: string | null;
  tab: TargetTab;
  deployId: string | null;
  serverId: string | null;
}

/** The saved choice, keeping only well-formed values: the data comes from disk. */
export function parseSaved(data: unknown): Saved {
  const saved = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const key = saved['environmentKey'];
  const tab = saved['tab'];
  const deployId = saved['deployId'];
  const serverId = saved['serverId'];
  return {
    environmentKey: typeof key === 'string' && ENVIRONMENT_KEY_PATTERN.test(key) ? key : null,
    tab: targetTabOf(tab) ?? 'activity',
    deployId: typeof deployId === 'string' && DEPLOY_ID_PATTERN.test(deployId) ? deployId : null,
    serverId: DeployRecordIdSchema.safeParse(serverId).success ? (serverId as string) : null,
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
  /**
   * The Server page shown instead; a hand-off's job opens its Activity there, and a provisioning run its Provision tab.
   * Each opening is a new object.
   */
  const server = shallowRef<ServerShown | null>(null);
  /** The Deploy sheet (the `deploy.deploy` hand-off): it never starts a deploy on arrival. */
  const sheet = shallowRef<{ environmentKey: string; ref: string } | null>(null);
  /** Create recipe's suggestion, shown in the Recipe tab until saved. */
  const draft = shallowRef<DeployProjectSection | null>(null);
  /** The Recipe tab shows its form instead of the saved recipe's summary (UI design pass v2, board OrbRecipe). */
  const editingRecipe = shallowRef(false);
  /** The environment deploy.runChecks asked to check: its Checks tab runs them, then clears this. */
  const checksAsked = shallowRef<string | null>(null);
  /**
   * The deploy deploy.runSmokeChecks opened (deploy Phase 4 plan §3.1.2): its run view shows its smoke checks and moves
   * focus to them. Nothing runs until Run is pressed.
   */
  const smokeAsked = shallowRef<string | null>(null);
  /**
   * The last read-only checks this window ran, by environment, and when (UI design pass v2, board OrbEnv: the Overview's
   * Checks ring). Only Run checks fills it: opening a page never runs them. Another Project starts empty.
   */
  const checkResults = shallowRef<Readonly<Record<string, { checks: DeployCheck[]; at: string }>>>({});
  function setChecks(environmentKey: string, checks: DeployCheck[]): void {
    checkResults.value = {
      ...checkResults.value,
      [environmentKey]: { checks, at: new Date().toISOString() },
    };
  }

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
    server.value = null;
  }

  function openRun(deployId: string, environmentKey?: string): void {
    if (environmentKey !== undefined && store.target(environmentKey)) chosenKey.value = environmentKey;
    runId.value = deployId;
    server.value = null;
  }

  function openServer(serverId: string, at: Partial<Omit<ServerShown, 'serverId'>> = {}): void {
    runId.value = null;
    server.value = {
      serverId,
      jobId: at.jobId ?? null,
      provisionId: at.provisionId ?? null,
      fix: at.fix ?? null,
      section: at.section ?? null,
      from: at.from ?? null,
    };
  }

  function closeRun(): void {
    runId.value = null;
  }

  function save(): void {
    const part = workspace.applets['deploy'];
    const data: Saved = {
      environmentKey: chosenKey.value,
      tab: tab.value,
      deployId: runId.value,
      serverId: server.value?.serverId ?? null,
    };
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
    server.value =
      restored.serverId === null ? null : { serverId: restored.serverId, jobId: null, provisionId: null };
    const offs = [
      watch([chosenKey, tab, runId, server], save),
      watch(
        () => store.projectId,
        () => {
          chosenKey.value = null;
          runId.value = null;
          draft.value = null;
          editingRecipe.value = false;
          checkResults.value = {};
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
    server,
    sheet,
    draft,
    editingRecipe,
    checksAsked,
    smokeAsked,
    checkResults,
    setChecks,
    shownKey,
    shown,
    select,
    openRun,
    closeRun,
    openServer,
    listen,
  };
});
