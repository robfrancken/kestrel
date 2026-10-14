import { NOTIFICATIONS_KEPT, SuiteNotificationSchema, type SuiteNotification } from '@suite/contracts';

import type { MockState } from './state';
import { invalidInput } from './timeline';

// Notifications in the mock (suite principles §7): the twin of the core's notifications/service.ts.

export type NotificationInput = Omit<SuiteNotification, 'id' | 'at' | 'read'>;

const clamp = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

/** Stores (keeping the newest NOTIFICATIONS_KEPT) and broadcasts notification.posted. */
export function postNotification(mock: MockState, input: NotificationInput): SuiteNotification {
  const parsed = SuiteNotificationSchema.safeParse({
    ...input,
    title: clamp(input.title, 200),
    body: clamp(input.body, 1000),
    id: `ntf_${mock.id()}`,
    at: mock.iso(),
    read: false,
  });
  if (!parsed.success) throw invalidInput('the notification', parsed.error);
  const notification = parsed.data;
  mock.notifications = [structuredClone(notification), ...mock.notifications].slice(0, NOTIFICATIONS_KEPT);
  mock.persist('notifications');
  mock.events.broadcast('notification.posted', { notification });
  return notification;
}

/** Marks these read; every one without ids. */
export function markNotificationsRead(mock: MockState, ids: string[] | undefined): void {
  const marked = ids === undefined ? null : new Set(ids);
  mock.notifications = mock.notifications.map((n) =>
    marked === null || marked.has(n.id) ? { ...n, read: true } : n,
  );
  mock.persist('notifications');
}
