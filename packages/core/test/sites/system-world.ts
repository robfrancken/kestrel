import type { ApprovalRequest, SiteBranch, SystemStep } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { ElevationOutcome } from '#core/applets/sites/system/elevate';
import { systemService, type SystemServiceDeps } from '#core/applets/sites/system/changes';
import { createMemoryStore } from '#core/store/memory';
import type { SiteRecordDraft } from '#core/store/types';

// A fake computer for the system-change tests: files in a map, an elevation that applies the steps it is given (or
// cancels, fails, or "succeeds" without writing), and a record of every approval, prompt and responder call. Nothing
// here touches the real system.

export const NOW = new Date('2026-10-27T10:00:00.000Z');
export const ORIGIN = { windowId: 1 } as unknown as OriginPort;

export const siteDraft = (name: string, branch: SiteBranch | null = null): SiteRecordDraft => ({
  name,
  slug: name,
  rootPath: `/projects/${name}`,
  projectId: null,
  environmentKey: null,
  phpSetting: 'auto',
  processes: {},
  branch,
});

export const branchOf = (mainSiteId: string): SiteBranch => ({
  name: 'feature/x',
  slug: 'feature-x',
  ref: 'refs/heads/feature/x',
  head: { sha: 'a'.repeat(40), subject: 'x', fetchedAt: null },
  mainSiteId,
  worktreePath: '/projects/shop.worktrees/feature-x',
  database: null,
  run: null,
});

export interface WorldOptions {
  platform: NodeJS.Platform;
  files?: Record<string, string>;
  resolvConf?: string | null;
  resolvectl?: boolean;
  pkexec?: boolean;
  /** Files that exist but can't be read (EACCES). */
  unreadable?: string[];
}

export function systemWorld(options: WorldOptions) {
  const store = createMemoryStore();
  const files = new Map(Object.entries(options.files ?? {}));
  const calls = {
    elevate: [] as (readonly SystemStep[])[],
    approve: [] as ApprovalRequest[],
    changed: [] as string[],
    responder: [] as string[],
  };
  const elevation = { outcome: 'done' as ElevationOutcome, writes: true };
  const deps: SystemServiceDeps = {
    store,
    platform: options.platform,
    read: (file) =>
      options.unreadable?.includes(file)
        ? Promise.reject(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
        : Promise.resolve(files.get(file) ?? null),
    probe: {
      resolvConf: () => Promise.resolve(options.resolvConf ?? null),
      resolvectl: () => Promise.resolve(options.resolvectl ?? false),
      pkexec: () => Promise.resolve(options.pkexec ?? true),
    },
    elevate(steps) {
      calls.elevate.push(steps);
      if (elevation.outcome === 'done' && elevation.writes) applySteps(files, steps);
      return Promise.resolve(elevation.outcome);
    },
    approve(request) {
      calls.approve.push(request);
      return Promise.resolve();
    },
    responder: {
      start(port) {
        calls.responder.push(`start ${port}`);
        return Promise.resolve();
      },
      stop() {
        calls.responder.push('stop');
        return Promise.resolve();
      },
    },
    changed: (kind) => void calls.changed.push(kind),
    now: () => NOW,
  };
  return { store, files, calls, elevation, deps, system: systemService(deps) };
}

/** What a successful elevated script does to the files. */
export function applySteps(files: Map<string, string>, steps: readonly SystemStep[]): void {
  for (const step of steps) {
    if (step.action === 'writeFile' || step.action === 'replaceFile') files.set(step.path, step.content);
    else if (step.action === 'removeFile') files.delete(step.path);
  }
}
