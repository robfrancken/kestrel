import type { SuiteNotification } from '@suite/contracts';

import type { FeatureContext } from '../../../shell/types';
import { useNotificationsStore } from '../stores/notifications';

// What the feature does with notifications (suite principles §7): keeps the list current, toasts a new one while the
// window has focus (the main process shows OS notifications while none has), and opens a notification's link as an
// in-app link: validated like any link, without the confirmation sheet.

const TOAST_KIND = { info: 'info', success: 'success', error: 'error' } as const;

/** Opens the notification's link in this window and marks it read. */
export function openNotification(ctx: FeatureContext, notification: SuiteNotification): void {
  const store = useNotificationsStore();
  store.open = false;
  void store.markRead(ctx.core, [notification.id]).catch(() => undefined);
  if (notification.link !== null)
    void ctx.links.open(notification.link, { external: false }).catch(() => undefined);
}

/** Loads the list, listens for new notifications and refreshes on focus; returns the teardown. */
export function listenForNotifications(ctx: FeatureContext): () => void {
  const store = useNotificationsStore();
  const refresh = (): void => void store.refresh(ctx.core).catch(() => undefined);
  refresh();
  const off = ctx.core.on('notification.posted', ({ notification }) => {
    store.add(notification);
    if (!document.hasFocus()) return;
    ctx.toasts.show({
      kind: TOAST_KIND[notification.level],
      title: notification.title,
      ...(notification.body === '' ? {} : { description: notification.body }),
      ...(notification.link === null
        ? {}
        : {
            action: {
              label: ctx.i18n.t('notifications.open'),
              run: () => openNotification(ctx, notification),
            },
          }),
    });
  });
  // Another window may have marked them read.
  window.addEventListener('focus', refresh);
  return () => {
    off();
    window.removeEventListener('focus', refresh);
  };
}
