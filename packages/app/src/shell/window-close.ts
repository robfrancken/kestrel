import type { Registry } from './registry';
import { DATABASE_APPLET, type useWorkspaceStore } from './stores/workspace';
import type { ShellTabs } from './tabs/service';
import type { CloseReason } from './types';

// Hunt 5 F11, F12: main asks the page before the window closes or the app quits (`app.closeWindow`). Every tab whose
// work would be lost asks about it in turn (its type's `closing`), brought on screen first; the window closes, or
// agrees to the quit, only when no tab kept its work.

type Workspace = ReturnType<typeof useWorkspaceStore>;

export interface WindowClose {
  /** Asks about the window's unsaved work, then closes it. Does nothing while an earlier request is still asking. */
  request(reason: CloseReason): Promise<void>;
}

export function createWindowClose(deps: {
  workspace: Pick<Workspace, 'connections' | 'setActiveConnection'>;
  registry: Pick<Registry, 'tabTypes'>;
  tabs: Pick<ShellTabs, 'activate'>;
  /** Shows an applet, leaving Home and closing a page. */
  switchApplet(appletId: string): void;
  close(): void;
}): WindowClose {
  let asking = false;

  /** Shows a tab: its connection's tabs in the database applet, with Home or a page out of the way. */
  function bringForward(connectionId: string, tabId: string): void {
    deps.switchApplet(DATABASE_APPLET);
    deps.workspace.setActiveConnection(connectionId);
    deps.tabs.activate(tabId);
  }

  async function settled(reason: CloseReason): Promise<boolean> {
    for (const bucket of [...deps.workspace.connections]) {
      for (const tab of [...bucket.tabs]) {
        const ask = await deps.registry.tabTypes.get(tab.type)?.closing?.(tab, reason);
        if (!ask) continue;
        bringForward(bucket.connectionId, tab.id);
        if (!(await ask())) return false;
      }
    }
    return true;
  }

  return {
    async request(reason) {
      if (asking) return;
      asking = true;
      try {
        if (await settled(reason)) deps.close();
      } finally {
        asking = false;
      }
    },
  };
}
