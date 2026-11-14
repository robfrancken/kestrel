import { suiteError } from '@suite/contracts';
import { Bell, CheckCheck } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '#app/shell/types';
import { listenForNotifications } from './composables/notifications';
import { useNotificationsStore } from './stores/notifications';

// Notifications (suite principles §7): the sidebar's Notifications line with the unread count (UI-10), the list of the
// core's last 50, and a toast for a new one while the window has focus. Suite-wide, on every screen. See README.md.

let shared: FeatureContext | null = null;
/** The feature context `setup` received; commands run outside components. */
function feature(): FeatureContext {
  if (!shared) throw suiteError('INTERNAL', 'The notifications feature is not set up');
  return shared;
}

export default defineFeature({
  id: 'notifications',
  sidebarItems: [
    {
      id: 'notifications.item',
      order: 10,
      group: 'bottom',
      component: () => import('./components/NotificationsItem.vue'),
    },
  ],
  commands: [
    {
      id: 'notifications.show',
      title: 'notifications.command.show',
      category: 'notifications.category',
      icon: Bell,
      run: () => {
        useNotificationsStore().open = true;
      },
    },
    {
      id: 'notifications.markAllRead',
      title: 'notifications.command.markAllRead',
      category: 'notifications.category',
      icon: CheckCheck,
      run: () => useNotificationsStore().markRead(feature().core),
    },
  ],
  setup(ctx) {
    shared = ctx;
    const stop = listenForNotifications(ctx);
    return () => {
      stop();
      if (shared === ctx) shared = null;
    };
  },
});
