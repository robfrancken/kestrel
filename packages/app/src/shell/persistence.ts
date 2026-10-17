import type { TabState } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { watch } from 'vue';

import type { useWorkspaceStore } from './stores/workspace';

type Workspace = ReturnType<typeof useWorkspaceStore>;

// Workspace persistence (WP 0.4 item 11): load at start, save at most every 500 ms (spec 02 §5.18).

/**
 * `applets` lists the registered applet ids, in switcher order; `keep` picks the tabs that come back even when
 * `restoreTabs` is off (their tab type's `restoreAlways`).
 */
export async function loadWorkspace(
  core: CoreClient,
  workspace: Workspace,
  windowId: string,
  restoreTabs: boolean,
  applets: readonly string[],
  keep?: (tab: TabState) => boolean,
): Promise<void> {
  workspace.windowId = windowId;
  if (applets[0] !== undefined) workspace.setActiveApplet(applets[0]);
  const saved = await core.workspace.load({ windowId });
  if (saved) workspace.hydrate(saved, restoreTabs, applets, keep);
}

export function autosaveWorkspace(core: CoreClient, workspace: Workspace, delayMs = 500): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const save = (): void => {
    // A failed save (core restarting) is retried until it lands, unless a newer change has scheduled its own save.
    void core.workspace.save({ state: workspace.snapshot() }).catch(() => {
      if (stopped || timer) return;
      timer = setTimeout(() => {
        timer = null;
        save();
      }, delayMs);
    });
  };
  // A change still waiting out the debounce is saved at once when the page goes away (reload, close).
  const flush = (): void => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    save();
  };
  const stop = watch(
    () => JSON.stringify(workspace.snapshot()),
    () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        save();
      }, delayMs);
    },
  );
  window.addEventListener('pagehide', flush);
  return () => {
    stopped = true;
    stop();
    window.removeEventListener('pagehide', flush);
    flush();
  };
}
