import { TableProperties } from '@lucide/vue';

import { defineFeature, type FeatureContext, type HandoffArgs } from '#app/shell/types';
import { openSnapshotDiff } from './composables/open';
import { SNAPSHOT_DIFF_TAB, type SnapshotDiffPayload } from './types';

// The step diff view (capture and snapshot design §14 and §16.4, WP 13.19b, workflow 7): what a step changed in a
// branch site's database, read-only. review's finding and sites' snapshot list open it through
// database.openSnapshotDiff with the diff's id; the tab reads it with snapshots.diff.get. It has nothing to run.

let feature: FeatureContext | null = null;

export default defineFeature({
  id: 'snapshot-diff',
  tabTypes: [
    {
      type: SNAPSHOT_DIFF_TAB,
      component: () => import('./components/SnapshotDiffTab.vue'),
      icon: TableProperties,
      title: (tab) => tab.title,
    },
  ],
  commands: [
    {
      id: 'database.openSnapshotDiff',
      title: 'snapshotDiff.command.open',
      category: 'snapshotDiff.category',
      icon: TableProperties,
      palette: false,
      // Not a link (the catalogue's `link: false`), and no link kinds: only the app hands over a diff's id.
      handoff: { kinds: [] },
      run: (args) => openSnapshotDiff(feature as FeatureContext, args as HandoffArgs<SnapshotDiffPayload>),
    },
  ],
  // Capture and snapshot design §11: the space all snapshots may take, and how many automatic ones each database keeps.
  settingsSections: [
    {
      id: 'snapshots',
      title: 'snapshotDiff.settings.title',
      order: 56,
      keys: ['snapshots.maxGiB', 'snapshots.autoKeep'],
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});
