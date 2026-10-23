import type { CodeEnvironmentInfo } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import type { FeatureContext } from '#app/shell/types';
import { workbench } from '../composables/context';

// Run-code design §3.3 and §6: where a scratchpad runs (the toolbar's target chip), what each environment's target is,
// what the target's folder holds (PHP, Laravel, Compose services) and the Project's class names for completion.
// Answers are cached; a Project change elsewhere drops that Project's, and a change to the safety settings drops every
// environment's policy, so the toolbar and Run read the same answer.

/**
 * The chip's choice: a Project environment, a folder picked with "Local folder…", a local site by its id (a branch
 * site's "Tinker here", local sites design §6.3), or neither (a global run).
 */
export type TargetChoice =
  | { kind: 'environment'; projectId: string; environmentKey: string }
  | { kind: 'folder'; path: string }
  | { kind: 'site'; siteId: string }
  | { kind: 'none' };

export interface Detected {
  php: { binary: string; version: string } | null;
  laravel: boolean;
  dockerServices: string[];
}

export interface EnvironmentPolicy {
  protected: boolean;
  readOnlyByDefault: boolean;
}

export const sameTarget = (a: TargetChoice, b: TargetChoice): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export const useTargetsStore = defineStore('code.targets', () => {
  const environmentCache = new Map<string, Promise<CodeEnvironmentInfo[]>>();
  const detectCache = new Map<string, Promise<Detected>>();
  const classCache = new Map<string, Promise<string[]>>();
  const policyCache = new Map<string, Promise<EnvironmentPolicy>>();
  /** Goes up whenever cached answers are dropped, so views ask again. */
  const revision = shallowRef(0);

  /** Caches a promise, forgetting it when it fails so the next call asks again. */
  function cached<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
    let found = cache.get(key);
    if (!found) {
      found = load();
      cache.set(key, found);
      found.catch(() => {
        if (cache.get(key) === found) cache.delete(key);
      });
    }
    return found;
  }

  const environments = (projectId: string): Promise<CodeEnvironmentInfo[]> =>
    cached(environmentCache, projectId, () => workbench().core.code.environments.list({ projectId }));

  /** What the target's folder holds; a global run with no folder has nothing to detect but PHP. */
  function detect(choice: TargetChoice): Promise<Detected> {
    const core = workbench().core;
    switch (choice.kind) {
      case 'environment':
        return cached(detectCache, `project:${choice.projectId}`, () =>
          core.code.detect({ projectId: choice.projectId }),
        );
      case 'folder':
        return cached(detectCache, `folder:${choice.path}`, () => core.code.detect({ path: choice.path }));
      case 'site':
        // The site's folder and PHP are the core's to find (its sites resolver): the renderer has nothing to detect.
        return Promise.resolve({ php: null, laravel: false, dockerServices: [] });
      default:
        return cached(detectCache, 'none', () => core.code.detect({}));
    }
  }

  const classNames = (projectId: string): Promise<string[]> =>
    cached(classCache, projectId, () => workbench().core.code.classNames({ projectId }));

  /**
   * What the environment's effective policy says about runs there (as Settings → Protected environments shows it):
   * whether it is protected (its `execute` rung asks first) and whether runs start Read-only.
   */
  const policy = (projectId: string, environmentKey: string): Promise<EnvironmentPolicy> =>
    cached(policyCache, `${projectId}/${environmentKey}`, async () => {
      const effective = await workbench().core.safety.effectivePolicy({ projectId, environmentKey });
      return { protected: effective.protected, readOnlyByDefault: effective.flags.readOnlyByDefault };
    });

  /** Drops what is cached about a Project (or everything); returns nothing. */
  function forget(projectId?: string): void {
    if (projectId === undefined) {
      environmentCache.clear();
      detectCache.clear();
      classCache.clear();
      policyCache.clear();
    } else {
      environmentCache.delete(projectId);
      detectCache.delete(`project:${projectId}`);
      classCache.delete(projectId);
      for (const key of policyCache.keys()) if (key.startsWith(`${projectId}/`)) policyCache.delete(key);
    }
    revision.value++;
  }

  /** Drops every environment's policy: the safety settings it is worked out from changed. */
  function forgetPolicies(): void {
    policyCache.clear();
    revision.value++;
  }

  /**
   * Drops a Project's answers when it changes elsewhere, everything when the PHP setting changes, and the policies when
   * a safety setting does.
   */
  function listen(ctx: FeatureContext): () => void {
    let phpBinary = useSettingsStore().settings['code.phpBinary'];
    const offs = [
      ctx.core.on('projects.changed', ({ projectId }) => forget(projectId)),
      ctx.core.on('settings.changed', ({ settings, keys }) => {
        if (settings['code.phpBinary'] !== phpBinary) forget();
        else if (keys.some((key) => key.startsWith('safety.'))) forgetPolicies();
        phpBinary = settings['code.phpBinary'];
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return { revision, environments, detect, classNames, policy, forget, listen };
});
