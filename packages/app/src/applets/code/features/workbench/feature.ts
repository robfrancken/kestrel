import { defineFeature } from '#app/shell/types';
import { scratchpadCommands } from './composables/commands';
import { attachWorkbench } from './composables/context';
import { historyCommands } from './composables/history';
import { runCommands } from './composables/run';
import { registerSearch } from './composables/search';
import { explainCommands } from './explain/handoff';
import { useRunsStore } from './stores/runs';
import { useScratchpadsStore } from './stores/scratchpads';
import { useWorkbenchTabsStore } from './stores/tabs';
import { useTargetsStore } from './stores/targets';

// The code applet's workbench (run-code design §6): scratchpads, the PHP editor, runs and their output. The shell shows
// a later applet only through its welcome view, so the workbench is that view and keeps its own tabs. See README.md.

export default defineFeature({
  id: 'workbench',
  welcomeView: () => import('./components/CodeWorkbench.vue'),
  commands: [...scratchpadCommands(), ...runCommands(), ...explainCommands(), ...historyCommands()],
  // Run-code design §5 and §10: the timeout and the PHP binary; query-lens design §7: the slow-query threshold and the
  // run history's two settings. All rendered from the settings schema.
  settingsSections: [
    {
      id: 'code',
      title: 'code.settings.title',
      order: 70,
      keys: [
        'code.phpBinary',
        'code.timeoutSeconds',
        'code.history.maxRuns',
        'code.history.keepOutput',
        'code.lens.slowQueryMs',
      ],
      // Settings v2 (board SetComet): Running code, Past runs, and the queries a run makes.
      headings: {
        'code.phpBinary': 'code.settings.heading.running',
        'code.history.maxRuns': 'code.settings.heading.history',
        'code.lens.slowQueryMs': 'code.settings.heading.queries',
      },
    },
  ],
  setup(ctx) {
    const stops = [
      attachWorkbench(ctx),
      useRunsStore().listen(ctx),
      useTargetsStore().listen(ctx),
      useScratchpadsStore().listen(ctx),
      useWorkbenchTabsStore().listen(),
      // Home's row for the code applet (UI design pass §3): the window's Project's scratchpads, yours and shared, not
      // the global ones.
      ctx.home.tool({
        applet: 'code',
        state: () => {
          const { projectId, list } = useScratchpadsStore();
          if (projectId === null) return null;
          const count =
            list.personal.filter((pad) => pad.projectId === projectId).length + list.shared.length;
          return { text: ctx.i18n.t('code.home.state', { count }, count) };
        },
      }),
      // Search's scratchpads (UI-19).
      registerSearch(ctx),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
