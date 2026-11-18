import { brand } from '@suite/brand';
import { parseDeepLink, type SuiteNotification } from '@suite/contracts';

import type { FeatureContext } from '#app/shell/types';
import { useNotificationsStore } from '../stores/notifications';

// What the feature does with notifications (suite principles §7): keeps the list current, toasts a new one while the
// window has focus (the main process shows OS notifications while none has), and opens a notification's link as an
// in-app link: validated like any link, without the confirmation sheet. The toast is one line, its title and its link
// (UI-14; the hunt of 2026-11-18, where a crash loop's toast ran to five lines): its body is in the list.

const TOAST_KIND = { info: 'info', success: 'success', error: 'error' } as const;

/** The toast's action names where the link goes: its command's title (UI clarity audit 2, item 23), else "Open". */
function linkLabel(ctx: FeatureContext, link: string): string {
  let commandId: string;
  try {
    commandId = parseDeepLink(link, brand.executableName).commandId;
  } catch {
    return ctx.i18n.t('notifications.open');
  }
  return ctx.commands.titleOf(commandId) ?? ctx.i18n.t('notifications.open');
}

/**
 * A finished long job: the core's job manager posts it for the database applet, with no link. The jobs feature
 * already toasts the job in every window, with Reveal in folder, so a second toast would only repeat it (UI clarity
 * audit 2, item 29). It still goes in the list.
 */
const jobNotification = (notification: SuiteNotification): boolean =>
  notification.applet === 'database' && notification.link === null;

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
    if (!document.hasFocus() || jobNotification(notification)) return;
    ctx.toasts.show({
      kind: TOAST_KIND[notification.level],
      title: notification.title,
      ...(notification.link === null
        ? {}
        : {
            action: {
              label: linkLabel(ctx, notification.link),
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
