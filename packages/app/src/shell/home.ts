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

/** Where keyboard focus goes as the screen changes between the applet, Home and a page (UI hunt 3, #12). */
export interface ScreenFocus {
  /**
   * Runs a switch made from the keyboard, then focuses the screen it shows: the element it last had, while that is
   * still on screen, else the main landmark, so the next Tab starts in its content rather than at the top of the
   * sidebar. Does nothing more when the screen stays the same.
   */
  switchTo(change: () => void): Promise<void>;
  stop(): void;
}

/**
 * Remembers each screen's focused element as the screen changes. Uncovering the applet (Home or a page closes) gives
 * it back the focus it had, unless something else took the focus meanwhile: its view turns inert while covered, so
 * the browser drops the focus. The check runs after the render, once a page that held the focus has gone.
 */
export function keepFocusAcrossScreens(workspace: Workspace, doc: Document): ScreenFocus {
  const screen = (): string =>
    workspace.page
      ? `page:${workspace.page.id}`
      : workspace.home
        ? 'home'
        : `applet:${workspace.activeApplet}`;
  const last = new Map<string, HTMLElement>();
  const main = (): HTMLElement | null => doc.querySelector('main');
  const onScreen = (element: HTMLElement | undefined): element is HTMLElement =>
    element !== undefined &&
    element.isConnected &&
    element.closest('[inert]') === null &&
    (main()?.contains(element) ?? false);
  const stopRemembering = watch(
    screen,
    (_now, before) => {
      const focused = doc.activeElement;
      if (focused instanceof HTMLElement && focused !== doc.body && main()?.contains(focused))
        last.set(before, focused);
    },
    { flush: 'pre' },
  );
  const stopRestoring = watch(
    () => workspace.covered,
    (covered) => {
      const target = last.get(screen());
      // Nothing has the focus: the body, or the main landmark a keyboard switch to Home focused.
      const free =
        doc.activeElement === null || doc.activeElement === doc.body || doc.activeElement === main();
      if (!covered && onScreen(target) && free) target.focus({ preventScroll: true });
    },
    { flush: 'post' },
  );
  return {
    async switchTo(change) {
      const before = screen();
      change();
      if (screen() === before) return;
      await nextTick();
      const target = last.get(screen());
      if (onScreen(target)) target.focus({ preventScroll: true });
      else main()?.focus({ preventScroll: true });
    },
    stop() {
      stopRemembering();
      stopRestoring();
    },
  };
}
