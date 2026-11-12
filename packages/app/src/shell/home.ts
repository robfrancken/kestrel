import { suiteError } from '@suite/contracts';
import { nextTick, shallowRef, watch } from 'vue';

import { byOrder } from './registry';
import type { useWorkspaceStore } from './stores/workspace';
import type { HomeSectionDefinition, HomeService } from './types';

// Home (home design §2): the sections features contribute, and when Home steps aside on its own.

type Workspace = ReturnType<typeof useWorkspaceStore>;

export interface HomeSections extends HomeService {
  /** Registered sections by order, then id. Reactive. */
  readonly list: readonly HomeSectionDefinition[];
}

const SECTION_ID = /^[a-z][a-z0-9-]*$/;

export function createHomeSections(): HomeSections {
  const sections = shallowRef<readonly HomeSectionDefinition[]>([]);
  return {
    get list() {
      return sections.value;
    },
    section(definition) {
      if (!SECTION_ID.test(definition.id))
        throw suiteError(
          'INTERNAL',
          `Home section id "${definition.id}" must be lowercase letters, digits and hyphens`,
        );
      if (sections.value.some((s) => s.id === definition.id))
        throw suiteError('INTERNAL', `Duplicate Home section "${definition.id}"`);
      sections.value = [...sections.value, definition].sort(byOrder);
      return () => {
        sections.value = sections.value.filter((s) => s !== definition);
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
