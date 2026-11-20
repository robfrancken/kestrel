import { APPLET_MENU, defineFeature } from '#app/shell/types';
import { managerCommands } from './composables/commands';
import { attachManager } from './composables/context';
import { registerHomeTool } from './composables/home';
import { registerSearch } from './composables/search';
import { useBranchStore } from './stores/branch';
import { useImageRunStore } from './stores/image-run';
import { useSiteLogsStore } from './stores/logs';
import { useManagedStore } from './stores/managed';
import { useNativeStore } from './stores/native';
import { useRequestStatsStore } from './stores/request-stats';
import { useRequestsStore } from './stores/requests';
import { useRecipeStore } from './stores/recipe';
import { useSitesStore } from './stores/sites';
import { useSiteSnapshotsStore } from './stores/snapshots';
import { useSystemStore } from './stores/system';
import { useManagerUiStore } from './stores/ui';

// The sites applet's manager (local sites design §11): the sites sidebar, the shown site's header, Overview, Logs and
// Settings tabs, Add site, and the Run branch dialog with its branch sites (Phase 2, WP 13.12a); the Recipe tab and
// personal processes (WP 13.12b); Home's Sites section, the palette verbs and the hand-offs to other applets (WP
// 13.12d). The shell shows a later applet only through its welcome view, so the manager is that view. See README.md.

export default defineFeature({
  id: 'manager',
  welcomeView: () => import('./components/SitesManager.vue'),
  commands: managerCommands(),
  // The native menu while {applet.sites} is on screen (hunt 5, design question 3): Add a site… in File; the shown
  // site's verbs in its own menu, Site; its logs in View.
  menus: [
    { menu: 'app.file', command: 'sites.add', group: '1-new' },
    { menu: APPLET_MENU, command: 'sites.toggle', group: '1-run', order: 1 },
    { menu: APPLET_MENU, command: 'sites.restart', group: '1-run', order: 2 },
    { menu: APPLET_MENU, command: 'sites.openInBrowser', group: '2-open', order: 1 },
    { menu: APPLET_MENU, command: 'sites.openInEditor', group: '2-open', order: 2 },
    { menu: APPLET_MENU, command: 'sites.openDatabase', group: '3-go', order: 1 },
    { menu: APPLET_MENU, command: 'sites.tinker', group: '3-go', order: 2 },
    { menu: APPLET_MENU, command: 'sites.showBranchRuns', group: '3-go', order: 3 },
    { menu: APPLET_MENU, command: 'sites.removeBranch', group: '9-remove' },
    { menu: 'app.view', command: 'sites.showLogs', group: '3-panels' },
  ],
  // Local sites design §4.2 "Settings" and §11.3: where preferred ports start, and what quitting and crashes do; Phase
  // 2's router port, branch checkouts' folder and container runtime (2.28.0); Phase 3's .test DNS and HTTPS ports
  // (2.32.0). Then the request inspector's retention and caps (capture and snapshot design §5.2–§5.3, 2.34.0).
  settingsSections: [
    {
      id: 'sites',
      title: 'sites.settings.title',
      order: 75,
      // Settings v2 (board SetOutpost): Sites, then Branches; the ports and the container runtime fold under More.
      keys: [
        'sites.autoRestart',
        'sites.idleMinutes',
        'sites.stopOnQuit',
        'sites.simpleMode',
        'sites.worktreesFolder',
        'sites.basePort',
        'sites.routerPort',
        'sites.httpsPort',
        'sites.dnsPort',
        'sites.containerRuntime',
      ],
      more: [
        'sites.basePort',
        'sites.routerPort',
        'sites.httpsPort',
        'sites.dnsPort',
        'sites.containerRuntime',
      ],
      headings: {
        'sites.autoRestart': 'sites.settings.heading.sites',
        'sites.worktreesFolder': 'sites.settings.heading.branches',
      },
    },
    {
      id: 'requests',
      title: 'sites.settings.requestsTitle',
      order: 76,
      keys: ['capture.retentionHours', 'capture.siteMiB', 'capture.bodyKiB'],
    },
  ],
  setup(ctx) {
    const sites = useSitesStore();
    const stops = [
      attachManager(ctx),
      sites.listen(ctx),
      useManagerUiStore().listen(),
      useSiteLogsStore().listen(ctx),
      useBranchStore().listen(ctx),
      useImageRunStore().listen(ctx),
      useRecipeStore().listen(ctx),
      useManagedStore().listen(ctx),
      useNativeStore().listen(ctx),
      useRequestsStore().listen(ctx),
      useRequestStatsStore().listen(ctx),
      useSystemStore().listen(ctx),
      useSiteSnapshotsStore().listen(ctx),
      // Home's row for the sites applet (UI design pass §3).
      registerHomeTool(ctx),
      // Search's sites (UI-19).
      registerSearch(ctx),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
