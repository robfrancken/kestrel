import { defineFeature } from '#app/shell/types';
import { integrationCommands } from './composables/commands';
import { attachIntegration } from './composables/context';
import { useToTestStore } from './stores/to-test';

// The review applet's place in the suite (review Phase 2 plan §3.8, review design §4.1): Home's *Pull requests to
// test*, the palette verb "test", and the approval view (`review.approvalFor`). It talks to the pulls feature only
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
      // Between Sites (35) and Deploys (40); hidden without an account.
      ctx.home.section({
        id: 'review-to-test',
        order: 38,
        title: 'review.home.title',
        component: () => import('./components/HomeToTest.vue'),
        when: () => toTest.shown,
        empty: () => toTest.empty,
        emptyText: 'review.home.empty',
        count: () => toTest.items.length,
        link: {
          label: 'review.home.all',
          icon: 'arrow',
          run: () => ctx.commands.execute('app.switchApplet', { appletId: 'review' }),
        },
      }),
    ];
    return () => {
      for (const stop of stops.reverse()) stop();
    };
  },
});
