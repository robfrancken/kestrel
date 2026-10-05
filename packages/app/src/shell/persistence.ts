import type { CoreClient } from '@suite/rpc';
import { watch } from 'vue';

import type { useWorkspaceStore } from './stores/workspace';

type Workspace = ReturnType<typeof useWorkspaceStore>;

// Workspace persistence (WP 0.4 item 11): load at start, save at most every 500 ms (spec 02 §5.18).

/** `applets` lists the registered applet ids, in switcher order. */
export async function loadWorkspace(
  core: CoreClient,
  workspace: Workspace,
  windowId: string,
  restoreTabs: boolean,
  applets: readonly string[],
): Promise<void> {
  workspace.windowId = windowId;
  if (applets[0] !== undefined) workspace.setActiveApplet(applets[0]);
  const saved = await core.workspace.load({ windowId });
  if (saved) workspace.hydrate(saved, restoreTabs, applets);
}

export function autosaveWorkspace(core: CoreClient, workspace: Workspace, delayMs = 500): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = watch(
    () => JSON.stringify(workspace.snapshot()),
    () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        // A failed save (core restarting) is retried by the next change.
        void core.workspace.save({ state: workspace.snapshot() }).catch(() => undefined);
      }, delayMs);
    },
  );
  return () => {
    stop();
    if (timer) clearTimeout(timer);
  };
}
