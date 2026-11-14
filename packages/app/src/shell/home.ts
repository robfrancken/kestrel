import { suiteError } from '@suite/contracts';
import { nextTick, shallowRef, watch } from 'vue';

import type { useWorkspaceStore } from './stores/workspace';
import type { HomeProjectDefinition, HomeService, HomeToolDefinition } from './types';

// Home (UI design pass §3): the Project it is about and the applets' rows features contribute, and when Home steps
// aside on its own.

type Workspace = ReturnType<typeof useWorkspaceStore>;

export interface Home extends HomeService {
  /** The Project's definition, once the projects feature has set it. Reactive. */
  readonly projectDefinition: HomeProjectDefinition | null;
  /** Each applet's row, by applet id. Reactive. */
  readonly tools: ReadonlyMap<string, HomeToolDefinition>;
}

export function createHome(): Home {
  const project = shallowRef<HomeProjectDefinition | null>(null);
  const tools = shallowRef<ReadonlyMap<string, HomeToolDefinition>>(new Map());
  return {
    get projectDefinition() {
      return project.value;
    },
    get tools() {
      return tools.value;
    },
    project(definition) {
      if (project.value) throw suiteError('INTERNAL', 'Home already has a Project');
      project.value = definition;
      return () => {
        if (project.value === definition) project.value = null;
      };
    },
    tool(definition) {
      if (tools.value.has(definition.applet))
        throw suiteError('INTERNAL', `Home already has a row for the applet "${definition.applet}"`);
      tools.value = new Map(tools.value).set(definition.applet, definition);
      return () => {
        if (tools.value.get(definition.applet) !== definition) return;
        const next = new Map(tools.value);
        next.delete(definition.applet);
        tools.value = next;
      };
    },
  };
}

/**
 * Leaves Home, and closes a page, when something brings another connection or tab to the front behind them (the
 * palette, a link, Open Anything), so it shows. A tab reopened in place (`replaceId`, Open Anything on the table already open) counts: it is
 * a new tab object with the same id; an update to the active tab isn't. Setting the same connection again (a background
 * reopen) or none (a reopen that failed) doesn't. Returns the function that stops.
 */
export function leaveHomeOnActivation(workspace: Workspace): () => void {
  return watch(
    () => [workspace.activeConnectionId, workspace.activeTab] as const,
    ([connection, tab], [previousConnection, previousTab]) => {
      if ((connection !== null && connection !== previousConnection) || (tab !== null && tab !== previousTab))
        workspace.reveal();
    },
  );
}

/**
 * Gives the applet back the focus it had when Home or a page covered it (its view turns inert, so the browser drops the
 * focus), unless something else took the focus meanwhile. Returns the function that stops.
 */
export function keepFocusAcrossHome(workspace: Workspace, doc: Document): () => void {
  let kept: HTMLElement | null = null;
  return watch(
    () => workspace.covered,
    (covered) => {
      if (covered) {
        kept =
          doc.activeElement instanceof HTMLElement && doc.activeElement !== doc.body
            ? doc.activeElement
            : null;
        return;
      }
      const target = kept;
      kept = null;
      if (target?.isConnected && (doc.activeElement === null || doc.activeElement === doc.body))
        void nextTick(() => target.focus({ preventScroll: true }));
    },
  );
}
