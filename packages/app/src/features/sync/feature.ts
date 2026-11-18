import { defineFeature } from '#app/shell/types';
import { syncSection } from './sections/sync';

// Settings and connection sync (WP 5.20 plan §3.9): Settings → Sync, and a status bar item while sync is on.
export default defineFeature({
  id: 'sync',
  settingsSections: [syncSection],
  statusBarItems: [
    {
      id: 'sync.status',
      align: 'right',
      order: 890,
      component: () => import('./components/SyncStatusItem.vue'),
    },
  ],
});
