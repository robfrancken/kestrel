import { defineFeature } from '#app/shell/types';
import { pullsCommands } from './composables/commands';
import { useReviewStore } from './stores/review';

// The review applet's pull requests (review design §4): the sidebar of open pull requests, the session panel with its
// target, checklist and finish dialog. The shell shows a later applet only through its welcome view, so this is that
// view. Signing in is the accounts feature's, reached by the command id `accounts.signIn`.

export default defineFeature({
  id: 'pulls',
  welcomeView: () => import('./components/ReviewView.vue'),
  commands: pullsCommands(),
  // Review design §3.6: how often the lists refresh while the applet is on screen, rendered from the settings schema.
  settingsSections: [
    { id: 'review', title: 'review.settings.title', order: 75, keys: ['review.refreshMinutes'] },
  ],
  setup(ctx) {
    return useReviewStore().listen(ctx);
  },
});
