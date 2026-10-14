import { suiteError } from '@suite/contracts';
import { Bell, CheckCheck } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '../../shell/types';
import { listenForNotifications } from './composables/notifications';
import { useNotificationsStore } from './stores/notifications';

// Notifications (suite principles §7): the bell in the status bar with the unread count, the list of the core's last
// 50, and a toast for a new one while the window has focus. Suite-wide, in every applet. See README.md.

let shared: FeatureContext | null = null;
/** The feature context `setup` received; commands run outside components. */
function feature(): FeatureContext {
  if (!shared) throw suiteError('INTERNAL', 'The notifications feature is not set up');
  return shared;
}

export default defineFeature({
  id: 'notifications',
  // The list as a dialog, for notifications.show while no bell is on screen.
  overlays: [() => import('./components/NotificationsDialog.vue')],
  statusBarItems: [
    {
      id: 'notifications.bell',
      align: 'right',
      order: 900,
      component: () => import('./components/NotificationsBell.vue'),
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
