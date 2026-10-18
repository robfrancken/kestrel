import { NOTIFICATIONS_KEPT, SuiteNotificationSchema, type SuiteNotification } from '@suite/contracts';
import { v7 as uuidv7 } from 'uuid';

import type { EventBus } from '../services';
import type { AppStore } from '../store/types';
import { clampText } from '../timeline/text';
import { invalidInput } from '../util/invalid-input';

// Notifications (suite principles §7): long jobs post one when they finish or fail. The core keeps the newest
// NOTIFICATIONS_KEPT; windows list them, and the main process shows an OS notification while no window is focused.
// Text is plain and built from names and messages the core already keeps secret-free. Later applets post through
// runtimeInternals(services).notifications.

export type NotificationInput = Omit<SuiteNotification, 'id' | 'at' | 'read'>;

export interface NotificationsService {
  /** Stores (keeping the newest NOTIFICATIONS_KEPT) and broadcasts notification.posted. INVALID_INPUT when invalid. */
  post(input: NotificationInput): SuiteNotification;
  /** Newest first. */
  list(): SuiteNotification[];
  /** Marks these read; every one without ids. */
  markRead(ids?: string[]): void;
}

export interface NotificationsDeps {
  store: AppStore;
  events: EventBus;
  now?: () => Date;
  newId?: () => string;
}

const TITLE_MAX = 200;
const BODY_MAX = 1000;

export function createNotificationsService(deps: NotificationsDeps): NotificationsService {
  const { store, events } = deps;
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => `ntf_${uuidv7()}`);

  return {
    post(input) {
      const parsed = SuiteNotificationSchema.safeParse({
        ...input,
        title: clampText(input.title, TITLE_MAX),
        body: clampText(input.body, BODY_MAX),
        id: newId(),
        at: now().toISOString(),
        read: false,
      });
      if (!parsed.success) throw invalidInput('the notification', parsed.error);
      const notification = parsed.data;
      store.notifications.add(notification, NOTIFICATIONS_KEPT);
      events.broadcast('notification.posted', { notification });
      return notification;
    },
    list: () => store.notifications.list(),
    markRead: (ids) => store.notifications.markRead(ids),
  };
}
