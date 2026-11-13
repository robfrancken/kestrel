import { suiteError, type TimelineFilter } from '@suite/contracts';
import { FolderOpen, FolderKanban, History, Layers } from '@lucide/vue';

import { defineFeature, type FeatureContext, type HandoffArgs } from '#app/shell/types';
import { manageProjects, openFolderAsProject } from './composables/actions';
import { useProjectsFlag } from './composables/flag';
import { PROJECTS_PAGE, showProject } from './composables/page';
import { listenForProjectsPrompts } from './composables/prompts';
import { startProjects } from './composables/session';
import { registerHome } from './home/register';
import { serversSection } from './sections/servers';
import { useProjectsStore } from './stores/projects';
import { useProjectsUiStore } from './stores/ui';

// Projects (suite integration I4, §5): the sidebar's Project switcher (UI design pass, UI-1), the Projects page (UI-9),
// Settings → Servers, and the `confirm` and Server-secret prompts. Everything but the prompts sits behind the hidden
// setting `labs.projects`. See README.md.

let shared: FeatureContext | null = null;
/** The feature context `setup` received; commands run outside components. */
function feature(): FeatureContext {
  if (!shared) throw suiteError('INTERNAL', 'The projects feature is not set up');
  return shared;
}

const flagOn = (): boolean => useProjectsFlag().value;
const hasActive = (): boolean => flagOn() && useProjectsStore().active !== null;

/**
 * shell.openTimeline (suite principles §5.3, §6): the envelope's Project (else the active one) on its Timeline tab. A
 * link's environment filters it unless the payload's filter names one. Links open it whatever labs.projects says.
 */
function openTimeline(ctx: FeatureContext, args: HandoffArgs<{ filter?: TimelineFilter }>): void {
  const projectId = args.projectId ?? useProjectsStore().active?.project.id;
  if (projectId === undefined) {
    ctx.toasts.show({ kind: 'info', title: ctx.i18n.t('projects.timeline.noProject') });
    return;
  }
  const environment = args.environmentKey === undefined ? {} : { environmentKey: args.environmentKey };
  showProject(ctx.pages, projectId, { timeline: { ...environment, ...args.payload.filter } });
}

export default defineFeature({
  id: 'projects',
  sidebarItems: [
    { id: 'projects.switcher', order: 10, component: () => import('./components/ProjectSwitcher.vue') },
    {
      id: 'projects.environment',
      order: 11,
      component: () => import('./components/EnvironmentSwitcher.vue'),
    },
  ],
  pages: [
    {
      id: PROJECTS_PAGE,
      title: 'projects.overview.title',
      component: () => import('./components/ProjectsPage.vue'),
    },
  ],
  overlays: [() => import('./components/ProjectsOverlay.vue')],
  settingsSections: [serversSection],
  commands: [
    {
      id: 'projects.open',
      title: 'projects.command.open',
      category: 'projects.category',
      icon: FolderOpen,
      when: flagOn,
      run: () => openFolderAsProject(feature()),
    },
    {
      id: 'projects.switch',
      title: 'projects.command.switch',
      category: 'projects.category',
      icon: FolderKanban,
      keybinding: { key: 'Mod+Alt+P' },
      when: flagOn,
      // With `{ projectId }` (null: No project) it switches; without, it opens the switcher.
      run: (args) => {
        const projectId = (args as { projectId?: string | null } | undefined)?.projectId;
        if (projectId === undefined) useProjectsUiStore().switcherMenu = true;
        else useProjectsStore().select(projectId);
      },
    },
    {
      id: 'projects.switchEnvironment',
      title: 'projects.command.switchEnvironment',
      category: 'projects.category',
      icon: Layers,
      keybinding: { key: 'Mod+Alt+N' },
      // Only while there's an environment to switch to: the sidebar's environment switcher shows then (UI-1).
      when: () => hasActive() && useProjectsStore().environmentSwitchable,
      run: (args) => {
        const environmentKey = (args as { environmentKey?: string } | undefined)?.environmentKey;
        if (environmentKey === undefined) useProjectsUiStore().environmentMenu = true;
        else useProjectsStore().selectEnvironment(environmentKey);
      },
    },
    {
      id: 'projects.manage',
      title: 'projects.command.manage',
      category: 'projects.category',
      when: flagOn,
      run: () => manageProjects(feature()),
    },
    {
      // The Server form, from Settings → Servers or another feature (the connection form's "Add a server…").
      id: 'projects.newServer',
      title: 'projects.command.newServer',
      category: 'projects.category',
      when: flagOn,
      run: () => void (useProjectsUiStore().serverForm = { serverId: null, linkTo: null }),
    },
    {
      id: 'projects.showOverview',
      title: 'projects.command.showOverview',
      category: 'projects.category',
      when: hasActive,
      // With `{ projectId }` (the link sheet's Link one…) it shows that Project; without, the active one.
      run: (args) => {
        const projectId =
          (args as { projectId?: string } | undefined)?.projectId ?? useProjectsStore().active?.project.id;
        if (projectId !== undefined) showProject(feature().pages, projectId);
      },
    },
    {
      id: 'shell.openTimeline',
      title: 'projects.command.openTimeline',
      category: 'projects.category',
      icon: History,
      when: flagOn,
      handoff: {
        kinds: 'environment',
        describe: (payload, t) =>
          t(
            (payload as { filter?: TimelineFilter } | undefined)?.filter === undefined
              ? 'projects.timeline.describe'
              : 'projects.timeline.describeFiltered',
          ),
      },
      verb: { phrase: 'projects.verb.timeline' },
      run: (args) => openTimeline(feature(), args as HandoffArgs<{ filter?: TimelineFilter }>),
    },
    {
      id: 'projects.editEnvironments',
      title: 'projects.command.editEnvironments',
      category: 'projects.category',
      when: hasActive,
      run: () => {
        const active = useProjectsStore().active;
        if (active) showProject(feature().pages, active.project.id, { environments: true });
      },
    },
  ],
  setup(ctx) {
    shared = ctx;
    const stops = [listenForProjectsPrompts(ctx), startProjects(ctx), registerHome(ctx)];
    return () => {
      for (const stop of stops) stop();
      if (shared === ctx) shared = null;
    };
  },
});
