import { isSuiteError } from '@suite/contracts';

import type { Logger } from './logger';
import type { Registry } from './registry';
import { DATABASE_APPLET, type useWorkspaceStore } from './stores/workspace';
import type { ShellTabs } from './tabs/service';
import type { CloseReason } from './types';

// Hunt 5 F11, F12: main asks the page before the window closes or the app quits (`app.closeWindow`). Every tab whose
// work would be lost asks about it in turn (its type's `closing`), brought on screen first; the window closes, or
// agrees to the quit, only when no tab kept its work. Nothing may trap the window, or the app: a tab whose check or
// question throws is logged and counts as having nothing to ask, and main's second quit goes ahead of a question
// still open.

type Workspace = ReturnType<typeof useWorkspaceStore>;

export interface WindowClose {
  /**
   * Asks about the window's unsaved work, then closes it. While an earlier request is still asking, one that insists
   * (main's second quit) closes the window at once, and any other does nothing.
   */
  request(reason: CloseReason, insist?: boolean): Promise<void>;
}

/** What a log line may say about an error: its code or name, never its message, which can quote the tab's content. */
const errorKind = (error: unknown): string =>
  isSuiteError(error) ? error.code : error instanceof Error ? error.name : typeof error;

export function createWindowClose(deps: {
  workspace: Pick<Workspace, 'connections' | 'setActiveConnection'>;
  registry: Pick<Registry, 'tabTypes'>;
  tabs: Pick<ShellTabs, 'activate'>;
  /** Shows an applet, leaving Home and closing a page. */
  switchApplet(appletId: string): void;
  close(): void;
  warn: Logger['warn'];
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
        try {
          const ask = await deps.registry.tabTypes.get(tab.type)?.closing?.(tab, reason);
          if (!ask) continue;
          bringForward(bucket.connectionId, tab.id);
          if (!(await ask())) return false;
        } catch (error) {
          deps.warn('Could not ask about a tab’s unsaved work; closing without it', {
            tabType: tab.type,
            reason,
            error: errorKind(error),
          });
        }
      }
    }
    return true;
  }

  return {
    async request(reason, insist = false) {
      if (asking) {
        if (insist) deps.close();
        return;
      }
      asking = true;
      try {
        if (await settled(reason)) deps.close();
      } finally {
        asking = false;
      }
    },
  };
}
