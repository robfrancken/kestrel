import type { CodeEnvironmentInfo, CodeRunLevel, CodeScratchpadRef } from '@suite/contracts';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { CodeRunParams } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import type { WorkbenchTab } from '../stores/tabs';
import { useTargetsStore, type EnvironmentPolicy, type TargetChoice } from '../stores/targets';
import { effectiveLevel } from './levels';

// Where a tab runs and at which safety level (run-code design §6 "Toolbar", query-lens design §5.1): plain functions
// over the stores, so the toolbar shows exactly what Run will send.

/** One string per target, for comparing choices and for what a level choice was made for. */
export function targetKey(target: TargetChoice): string {
  switch (target.kind) {
    case 'environment':
      return `environment:${target.projectId}/${target.environmentKey}`;
    case 'folder':
      return `folder:${target.path}`;
    case 'site':
      return `site:${target.siteId}`;
    default:
      return 'none';
  }
}

/** The Project a scratchpad belongs to: a shared file's, a personal scratchpad's; null for a global one. */
export function scratchpadProject(ref: CodeScratchpadRef): string | null {
  if (ref.source === 'shared') return ref.projectId;
  return useScratchpadsStore().personal(ref.scratchpadId)?.projectId ?? null;
}

/**
 * A tab's target until the user picks one: the window's environment when the scratchpad belongs to the window's
 * Project, else the scratchpad's own environment, else no folder.
 */
export function initialTarget(ref: CodeScratchpadRef): TargetChoice {
  const scratchpads = useScratchpadsStore();
  const active = scratchpads.projectId === null ? null : useWorkspaceStore().activeProject;
  const projectId = scratchpadProject(ref);
  if (projectId !== null && active?.projectId === projectId)
    return { kind: 'environment', projectId, environmentKey: active.environmentKey };
  const pad = ref.source === 'personal' ? scratchpads.personal(ref.scratchpadId) : undefined;
  if (pad?.projectId && pad.environmentKey)
    return { kind: 'environment', projectId: pad.projectId, environmentKey: pad.environmentKey };
  return { kind: 'none' };
}

export const targetOf = (tab: WorkbenchTab): TargetChoice => tab.target ?? initialTarget(tab.ref);

/** The Project whose environments the chip offers: the target's, the scratchpad's, else the window's. */
export function chipProject(tab: WorkbenchTab): string | null {
  const target = targetOf(tab);
  if (target.kind === 'environment') return target.projectId;
  return scratchpadProject(tab.ref) ?? useScratchpadsStore().projectId;
}

/**
 * The tab's safety level (query-lens design §5.1): what the user (or a hand-off) chose for this very target, else that
 * target's default. Plain PHP starts at Write and offers nothing else, but a level chosen for it still goes as chosen,
 * for the core to refuse; a target whose app the renderer can't see (null) offers every level.
 */
export function tabLevel(
  tab: WorkbenchTab,
  target: TargetChoice,
  facts: { laravel: boolean | null; readOnlyByDefault: boolean },
): CodeRunLevel {
  const chosen = tab.level?.for === targetKey(target) ? tab.level.level : undefined;
  return effectiveLevel(chosen, {
    readOnlyByDefault: facts.readOnlyByDefault,
    inProject: target.kind === 'environment',
    laravel: facts.laravel !== false,
  });
}

/** Outside a Project environment nothing asks first, and runs start at Write. */
const UNPROTECTED: EnvironmentPolicy = { protected: false, readOnlyByDefault: false };
/** A policy the core can't give counts as protected and Read-only by default: the safe side. */
const UNKNOWN_POLICY: EnvironmentPolicy = { protected: true, readOnlyByDefault: true };

/**
 * The target's policy as the toolbar and Run both read it: one cached answer (the targets store drops it when a safety
 * setting or the Project changes) and the same fallback when it can't be had, so Run sends the level the toolbar shows.
 */
export function environmentPolicy(target: TargetChoice): Promise<EnvironmentPolicy> {
  if (target.kind !== 'environment') return Promise.resolve(UNPROTECTED);
  return useTargetsStore()
    .policy(target.projectId, target.environmentKey)
    .catch(() => UNKNOWN_POLICY);
}

/**
 * Whether the target runs Laravel, as far as the renderer can tell: code.detect reads the local folder, which is the
 * app only for a folder, no folder, or an environment that runs locally. A server or Docker target runs the app
 * somewhere else, and only the core knows a site's folder, so that's unknown (null): every level stays on offer, and
 * the core fails closed if it must.
 */
export function laravelAt(
  target: TargetChoice,
  info: CodeEnvironmentInfo | null | undefined,
  detected: { laravel: boolean } | null,
): boolean | null {
  const remote = target.kind === 'environment' && (info?.settings.target ?? 'local') !== 'local';
  return remote || target.kind === 'site' ? null : (detected?.laravel ?? null);
}

/**
 * What Run sends: the code, the level, the scratchpad, and the environment or the picked folder. A shared scratchpad
 * names its file (for its `code://<name>` traces and its history), which needs its Project in the params: there is
 * none to send for a run in no folder, which then runs as an unnamed scratchpad.
 */
export function runParams(
  code: string,
  ref: CodeScratchpadRef,
  target: TargetChoice,
  level: CodeRunLevel,
): CodeRunParams {
  const base = { code, level, ...(ref.source === 'personal' ? { scratchpadId: ref.scratchpadId } : {}) };
  const shared = ref.source === 'shared' ? ref : null;
  switch (target.kind) {
    case 'environment':
      return {
        ...base,
        projectId: target.projectId,
        environmentKey: target.environmentKey,
        ...(shared?.projectId === target.projectId ? { sharedFileName: shared.fileName } : {}),
      };
    case 'folder':
    case 'site':
      return {
        ...base,
        target:
          target.kind === 'folder'
            ? { kind: 'local', path: target.path }
            : { kind: 'site', siteId: target.siteId },
        ...(shared ? { projectId: shared.projectId, sharedFileName: shared.fileName } : {}),
      };
    default:
      return base;
  }
}

/** How an environment runs its code, with what the sentences about it name. */
export interface EnvironmentPlace {
  kind: 'local' | 'docker' | 'server' | 'sites';
  params: Record<string, string>;
}

/** Where an environment's runs go, as its target settings say (Local until they say otherwise). */
export function environmentPlace(
  info: CodeEnvironmentInfo | null | undefined,
  noServer: string,
): EnvironmentPlace {
  const settings = info?.settings ?? { target: 'local' as const };
  switch (settings.target) {
    case 'server':
      return { kind: 'server', params: { server: info?.serverName ?? noServer } };
    case 'docker':
      return { kind: 'docker', params: { service: settings.service } };
    case 'sites':
      return { kind: 'sites', params: {} };
    default:
      return { kind: 'local', params: {} };
  }
}

/** The last segment of a folder path, for the header's sentence. */
export function folderName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || path
  );
}
