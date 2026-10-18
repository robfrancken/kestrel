import type { CodeEnvironmentInfo } from '@suite/contracts';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { CodeRunParams } from '../stores/runs';
import { useScratchpadsStore, type ScratchpadRef } from '../stores/scratchpads';
import type { WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';

// Where a tab runs and whether it rolls back (run-code design §6 "Toolbar", CM6): plain functions over the stores, so
// the toolbar shows exactly what Run will send.

/** One string per target, for comparing choices and for what a rollback choice was made for. */
export function targetKey(target: TargetChoice): string {
  switch (target.kind) {
    case 'environment':
      return `environment:${target.projectId}/${target.environmentKey}`;
    case 'folder':
      return `folder:${target.path}`;
    default:
      return 'none';
  }
}

/** The Project a scratchpad belongs to: a shared file's, a personal scratchpad's; null for a global one. */
export function scratchpadProject(ref: ScratchpadRef): string | null {
  if (ref.source === 'shared') return ref.projectId;
  return useScratchpadsStore().personal(ref.scratchpadId)?.projectId ?? null;
}

/**
 * A tab's target until the user picks one: the window's environment when the scratchpad belongs to the window's
 * Project, else the scratchpad's own environment, else no folder.
 */
export function initialTarget(ref: ScratchpadRef): TargetChoice {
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
 * The rollback toggle (CM6): what the user (or a hand-off) chose for this very target, else on in a protected
 * environment and off elsewhere. Plain PHP has nothing to roll back, so it is off there whatever was chosen.
 */
export function effectiveRollback(
  tab: WorkbenchTab,
  target: TargetChoice,
  facts: { laravel: boolean | null; protected: boolean },
): boolean {
  if (facts.laravel === false) return false;
  const chosen = tab.rollback?.for === targetKey(target) ? tab.rollback.on : undefined;
  return chosen ?? (target.kind === 'environment' && facts.protected);
}

/**
 * Whether the target runs Laravel, as far as the renderer can tell: code.detect reads the local folder, which is the
 * app only for a folder, no folder, or an environment that runs locally. A server or Docker target runs the app
 * somewhere else, so that's unknown (null): its default stays, and the core reports rollbackUnavailable if it must.
 */
export function laravelAt(
  target: TargetChoice,
  info: CodeEnvironmentInfo | null | undefined,
  detected: { laravel: boolean } | null,
): boolean | null {
  const remote = target.kind === 'environment' && (info?.settings.target ?? 'local') !== 'local';
  return remote ? null : (detected?.laravel ?? null);
}

/** What Run sends: the code, the scratchpad, and the environment or the picked folder. */
export function runParams(
  code: string,
  ref: ScratchpadRef,
  target: TargetChoice,
  rollback: boolean,
): CodeRunParams {
  const base = { code, rollback, ...(ref.source === 'personal' ? { scratchpadId: ref.scratchpadId } : {}) };
  switch (target.kind) {
    case 'environment':
      return { ...base, projectId: target.projectId, environmentKey: target.environmentKey };
    case 'folder':
      return { ...base, target: { kind: 'local', path: target.path } };
    default:
      return base;
  }
}

/** The last segment of a folder path, for the chip. */
export function folderName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || path
  );
}
