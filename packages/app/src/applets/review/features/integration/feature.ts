import { defineFeature } from '#app/shell/types';
import { integrationCommands } from './composables/commands';
import { attachIntegration } from './composables/context';
import { useToTestStore } from './stores/to-test';

// The review applet's place in the suite (review Phase 2 plan §3.8, review design §4.1): Home's row (what waits for
// you to test), the palette verb "test", and the approval view (`review.approvalFor`). It talks to the pulls feature only
// through command ids (review.testPullRequest) and the core (03 §5). See README.md.

export default defineFeature({
  id: 'integration',
  commands: integrationCommands(),
  // The approval view opens over whatever is on screen, as deploy's plan row asks for it.
  overlays: [() => import('./components/ApprovalOverlay.vue')],
  setup(ctx) {
    const toTest = useToTestStore();
    const stops = [
      attachIntegration(ctx),
      toTest.listen(ctx),
      // Home's row for the review applet (UI design pass §3): what waits for you to test, once there is an account.
      ctx.home.tool({
        applet: 'review',
        state: () => {
          if (!toTest.shown) return { text: ctx.i18n.t('review.home.noAccount') };
          const count = toTest.items.length;
          return { text: ctx.i18n.t('review.home.waiting', { count }, count) };
        },
        stat: () => {
          if (!toTest.shown) return null;
          const count = toTest.items.length;
          return {
            value: count,
            label: ctx.i18n.t('review.home.stat', { count }, count),
            ...(count > 0
              ? { badge: { text: ctx.i18n.t('review.home.statWaiting'), tone: 'warning' as const } }
              : {}),
          };
        },
      }),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
