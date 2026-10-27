import { defineFeature } from '#app/shell/types';
import { managerCommands } from './composables/commands';
import { attachManager } from './composables/context';
import { homeSites } from './composables/view';
import { useBranchStore } from './stores/branch';
import { useSiteLogsStore } from './stores/logs';
import { useManagedStore } from './stores/managed';
import { useNativeStore } from './stores/native';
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
  // Local sites design §4.2 "Settings" and §11.3: where preferred ports start, and what quitting and crashes do; Phase
  // 2's router port, branch checkouts' folder and container runtime (2.28.0); Phase 3's .test DNS and HTTPS ports
  // (2.32.0). Then the request inspector's retention and caps (capture and snapshot design §5.2–§5.3, 2.34.0).
  settingsSections: [
    {
      id: 'sites',
      title: 'sites.settings.title',
      order: 75,
      keys: [
        'sites.basePort',
        'sites.stopOnQuit',
        'sites.autoRestart',
        'sites.routerPort',
        'sites.httpsPort',
        'sites.dnsPort',
        'sites.worktreesFolder',
        'sites.containerRuntime',
        'sites.simpleMode',
        'sites.idleMinutes',
      ],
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
      useRecipeStore().listen(ctx),
      useManagedStore().listen(ctx),
      useNativeStore().listen(ctx),
      useRequestsStore().listen(ctx),
      useSystemStore().listen(ctx),
      useSiteSnapshotsStore().listen(ctx),
      // Home's Sites section (§10.5): the sites that serve, after Servers; hidden while none does.
      ctx.home.section({
        id: 'sites',
        order: 35,
        title: 'sites.home.title',
        component: () => import('./components/home/HomeSites.vue'),
        when: () => homeSites(sites.sites).length > 0,
        count: () => homeSites(sites.sites).length,
        link: {
          label: 'sites.home.all',
          icon: 'arrow',
          run: () => ctx.commands.execute('app.switchApplet', { appletId: 'sites' }),
        },
      }),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
