import { Camera, ClipboardCheck, GitPullRequest, RefreshCw } from '@lucide/vue';

import { defineFeature } from '#app/shell/types';
import { pullsCommands } from './composables/commands';
import { useFindingsStore } from './stores/findings';
import { useReviewStore } from './stores/review';
import { useBranchSiteStore } from './stores/site';
import { useReviewWindowStore } from './stores/window';

// The review applet's pull requests (review design §4): the sidebar of open pull requests, the session panel with its
// target, checklist and finish dialog. The shell shows a later applet only through its welcome view, so this is that
// view. Signing in is the accounts feature's, reached by the command id `accounts.signIn`.

export default defineFeature({
  id: 'pulls',
  welcomeView: () => import('./components/ReviewView.vue'),
  commands: pullsCommands(),
  // Review design §3.6: how often the lists refresh while the applet is on screen, and (Phase 2 plan §3.4) how long a
  // closed pull request's screenshots are kept, rendered from the settings schema.
  settingsSections: [
    {
      id: 'review',
      title: 'review.settings.title',
      order: 75,
      keys: ['review.mode', 'review.refreshMinutes', 'review.evidence.retentionDays'],
      // Settings v2 (board SetAirlock): Sessions, Pull requests and Evidence as cards, each with its icon.
      headings: {
        'review.mode': 'review.settings.heading.sessions',
        'review.refreshMinutes': 'review.settings.heading.pulls',
        'review.evidence.retentionDays': 'review.settings.heading.evidence',
      },
      icons: {
        rows: {
          'review.mode': ClipboardCheck,
          'review.refreshMinutes': RefreshCw,
          'review.evidence.retentionDays': Camera,
        },
        groups: {
          'review.settings.heading.sessions': ClipboardCheck,
          'review.settings.heading.pulls': GitPullRequest,
          'review.settings.heading.evidence': Camera,
        },
      },
    },
    // Phase 3 plan §3.1.4: the hosts every review window of the repository may reach, with Remove.
    {
      id: 'reviewHosts',
      title: 'review.settings.hosts.title',
      order: 76,
      component: () => import('./components/BrowseHostsSettings.vue'),
    },
  ],
  setup(ctx) {
    const offs = [
      useReviewStore().listen(ctx),
      useBranchSiteStore().listen(ctx),
      useReviewWindowStore().listen(ctx),
      useFindingsStore().listen(ctx),
    ];
    return () => {
      for (const off of offs) off();
    };
  },
});
