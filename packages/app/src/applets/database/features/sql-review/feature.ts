import { ScrollText } from '@lucide/vue';

import { defineFeature, type FeatureContext, type HandoffArgs } from '#app/shell/types';
import { openSqlReview } from './composables/open';
import { SQL_REVIEW_TAB, type SqlReviewHandoff } from './types';

// The SQL review (deploy Phase 2 plan §3.8, DEPLOY-16, workflow 8): a read-only tab of SQL that runs somewhere else,
// the migrations a deploy will run, with the safety classifier's flags. It has no Run: Copy, and Open as a query, which
// opens an unsaved query tab with the text and runs nothing (the query tab's Run goes through query.run and its
// safety gate, like any statement typed there). Only the deploy applet opens it, through database.openSqlReview.

let feature: FeatureContext | null = null;

export default defineFeature({
  id: 'sql-review',
  tabTypes: [
    {
      type: SQL_REVIEW_TAB,
      component: () => import('./components/SqlReviewTab.vue'),
      icon: ScrollText,
      title: (tab) => tab.title,
    },
  ],
  commands: [
    {
      id: 'database.openSqlReview',
      title: 'sqlReview.command.open',
      category: 'sqlReview.category',
      icon: ScrollText,
      palette: false,
      // Not a link (Q11): it carries SQL, so it has no line for the link sheet. No link kinds: the Project overview has
      // no SQL to hand over.
      handoff: { kinds: [] },
      run: (args) => openSqlReview(feature as FeatureContext, args as HandoffArgs<SqlReviewHandoff>),
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});
