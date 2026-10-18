import { watch } from 'vue';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { useActivityStore } from '../stores/activity';
import { useProjectsStore } from '../stores/projects';
import { useServersStore } from '../stores/servers';
import { useProjectsFlag } from './flag';

// Keeps the projects store current while `labs.projects` is on (suite integration §4.5, §5.6). With the flag off it
// calls nothing: the window shows no Project, as before. A window restored on a Project that is gone (removed, its
// folder missing, or its environment removed) falls back to No project with a toast, once.

/** Starts following the flag; returns the function that stops. */
export function startProjects(ctx: FeatureContext): () => void {
  const store = useProjectsStore();
  const servers = useServersStore();
  const activity = useActivityStore();
  const workspace = useWorkspaceStore();
  const flag = useProjectsFlag();

  /** Falls back to No project when the active Project no longer resolves; says so once. */
  function dropIfGone(toast: string): void {
    if (workspace.activeProject === null || store.active !== null) return;
    store.select(null);
    ctx.toasts.show({ kind: 'warning', title: ctx.i18n.t(toast) });
  }

  async function reload(toast: string): Promise<void> {
    try {
      await store.refresh(ctx.core);
    } catch {
      // The core is restarting; the reconnect refreshes again.
      return;
    }
    dropIfGone(toast);
    await store.resolve(ctx.core);
  }

  function run(): () => void {
    void reload('projects.toast.restoreMissing');
    // Home's Servers and Recent activity (home design §3) show without opening Settings or a Project first.
    void servers.refresh(ctx.core).catch(() => undefined);
    const offs = [
      watch(
        () => store.projects,
        (projects) => void activity.load(ctx.core, projects),
        { immediate: true },
      ),
      ctx.core.on('timeline.appended', ({ event }) => activity.add(event)),
      ctx.core.on('projects.changed', () => {
        store.revision++;
        void reload('projects.toast.activeGone');
      }),
      ctx.core.on('servers.changed', () => {
        store.revision++;
        void store.resolve(ctx.core);
      }),
      servers.listen(ctx.core),
      watch(
        () => JSON.stringify(workspace.activeProject),
        () => void store.resolve(ctx.core),
      ),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  let stop: (() => void) | null = null;
  const stopWatching = watch(
    flag,
    (on) => {
      stop?.();
      stop = on ? run() : null;
      if (!on) {
        workspace.environmentTag = null;
        activity.clear();
      }
    },
    { immediate: true },
  );
  return () => {
    stopWatching();
    stop?.();
  };
}
