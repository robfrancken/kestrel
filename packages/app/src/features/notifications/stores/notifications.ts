import { NOTIFICATIONS_KEPT, type SuiteNotification } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';

import type { CoreClient } from '../../../shell/types';

// The in-app notification list (suite principles §7): what the core keeps (the newest NOTIFICATIONS_KEPT), newest
// first, and whether the bell's list is open.

export const useNotificationsStore = defineStore('notifications', () => {
  const items = shallowRef<SuiteNotification[]>([]);
  const open = shallowRef(false);
  /** Bells on screen (the status bar's belongs to a connection's workspace); with none, the list opens as a dialog. */
  const bells = shallowRef(0);
  const unread = computed(() => items.value.filter((n) => !n.read).length);

  async function refresh(core: CoreClient): Promise<void> {
    items.value = await core.notifications.list();
  }

  function add(notification: SuiteNotification): void {
    items.value = [notification, ...items.value.filter((n) => n.id !== notification.id)].slice(
      0,
      NOTIFICATIONS_KEPT,
    );
  }

  /** Marks these read (every one without ids), here at once and in the core. */
  async function markRead(core: CoreClient, ids?: string[]): Promise<void> {
    items.value = items.value.map((n) =>
      ids === undefined || ids.includes(n.id) ? { ...n, read: true } : n,
    );
    await core.notifications.markRead(ids === undefined ? {} : { ids });
  }

  return { items, open, bells, unread, refresh, add, markRead };
});
