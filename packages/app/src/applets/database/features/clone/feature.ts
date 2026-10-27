import { DatabaseZap } from '@lucide/vue';

import { defineFeature, type FeatureContext, type HandoffArgs } from '#app/shell/types';
import { openClone } from './composables/handoff';
import type { CloneTablesPayload } from './types';

// Masked clones (capture and snapshot design §10.2, §13 and §16.4, WP 13.19c, workflow 11, XFER-5): a Project hands
// over two environments and the tables to clone from one into the other. The dialog shows the core's plan (the
// masking table, the columns to check by hand, what masking doesn't promise, every step) and Clone applies exactly that
// plan; the core streams, masks and checks before the target is touched.

let feature: FeatureContext | null = null;

export default defineFeature({
  id: 'clone',
  overlays: [() => import('./components/CloneDialog.vue')],
  commands: [
    {
      id: 'database.cloneTables',
      title: 'clone.command.open',
      category: 'clone.category',
      icon: DatabaseZap,
      palette: false,
      // Not a link (the catalogue's `link: false`), and no link kinds: a Project hands over its own environments.
      handoff: {
        kinds: [],
        describe: (payload, t) => {
          const { fromEnv, toEnv, tables } = payload as CloneTablesPayload;
          return t('clone.handoff.describe', { count: tables.length, source: fromEnv, target: toEnv });
        },
      },
      run: (args) => openClone(feature as FeatureContext, args as HandoffArgs<CloneTablesPayload>),
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});
