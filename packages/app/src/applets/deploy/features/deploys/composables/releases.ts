import {
  toSuiteError,
  type CORE_METHODS,
  type DeployRelease,
  type DeployTarget,
  type ResultOf,
} from '@suite/contracts';
import { onScopeDispose, shallowRef, watch, type Ref } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { useShell } from '#app/shell/use-shell';
import { failureText } from './context';
import { isFinal } from './view';

// What the environment's Server holds (deploy applet design §3.3, §4.1 "Releases"): the live release, the kept releases
// and the team's history from every machine, read over SSH when the target shows and again when one of its runs ends.
// A Server that can't be read says why in place, without a toast. The script strategy keeps no releases.

export type ServerReleases = ResultOf<typeof CORE_METHODS, 'deploy.releases.list'>;

/** A read of the environment's Server: its value, null before or without one, and why it failed, in words. */
export interface ServerRead<T> {
  data: Ref<T | null>;
  loading: Ref<boolean>;
  /** Why the Server couldn't be read, in words; null when it could (or hasn't been asked). */
  failure: Ref<string | null>;
  load(): Promise<void>;
}

export type Releases = ServerRead<ServerReleases>;

/** The release live on the Server, when the Server says which. */
export const liveRelease = (releases: ServerReleases | null): DeployRelease | null =>
  releases?.releases.items.find((release) => release.current) ?? null;

/** Whether the environment's Server can be read: it has settings, and nothing but an unapproved recipe stops it. */
export const serverReadable = (target: DeployTarget): boolean =>
  (target.problem === null || target.problem === 'recipeNotApproved') && target.settings !== null;

/**
 * Reads the environment's Server when the target shows, and again when one of its runs ends; a later read wins over an
 * earlier one still on its way. `read` may resolve null for "nothing to show".
 */
export function useServerRead<T>(
  projectId: () => string | null,
  target: () => DeployTarget,
  read: (
    core: FeatureContext['core'],
    params: { projectId: string; environmentKey: string },
  ) => Promise<T | null>,
): ServerRead<T> {
  const ctx = useShell();
  const data = shallowRef<T | null>(null);
  const loading = shallowRef(false);
  const failure = shallowRef<string | null>(null);
  let asked = 0;

  async function load(): Promise<void> {
    const id = projectId();
    const shown = target();
    const mine = (asked += 1);
    if (id === null || !serverReadable(shown)) {
      data.value = null;
      return;
    }
    loading.value = true;
    try {
      const found = await read(ctx.core, { projectId: id, environmentKey: shown.environmentKey });
      if (mine !== asked) return;
      data.value = found;
      failure.value = null;
    } catch (error) {
      if (mine !== asked) return;
      data.value = null;
      failure.value = failureText(toSuiteError(error), ctx.i18n);
    } finally {
      if (mine === asked) loading.value = false;
    }
  }

  watch(
    () => [projectId(), target().environmentKey, target().problem],
    () => void load(),
    { immediate: true },
  );
  onScopeDispose(
    ctx.core.on('deploy.run.changed', ({ run }) => {
      if (
        run.projectId === projectId() &&
        run.environmentKey === target().environmentKey &&
        isFinal(run.state)
      )
        void load();
    }),
  );
  return { data, loading, failure, load };
}

export const useReleases = (projectId: () => string | null, target: () => DeployTarget): Releases =>
  useServerRead(projectId, target, (core, params) => core.deploy.releases.list(params));
