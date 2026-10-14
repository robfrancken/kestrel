import { z } from 'zod';

import { AppletIdSchema } from './applets';
import { ENVIRONMENT_KEY_PATTERN } from './projects';
import { ItemLinkSchema } from './protection';

// Suite principles and shell design §7: long jobs post a notification when they finish or fail; the core keeps the
// last 50 and the main process shows an OS notification while no window is focused. F4 (WP 11.4) implements them.
// Named SuiteNotification so it never clashes with the DOM's Notification.

export interface SuiteNotification {
  id: string;
  applet: string;
  level: 'info' | 'success' | 'error';
  title: string; // plain text, ≤ 200 chars, never a secret
  body: string; // plain text, ≤ 1,000 chars, never a secret
  at: string;
  read: boolean;
  link: string | null; // deep link that reopens the item; null: clicking just focuses the app
  projectId: string | null;
  environmentKey: string | null;
}

/** How many notifications the in-app list keeps. */
export const NOTIFICATIONS_KEPT = 50;

export const SuiteNotificationSchema = z.object({
  id: z.string(),
  applet: AppletIdSchema,
  level: z.enum(['info', 'success', 'error']),
  title: z.string().min(1).max(200),
  body: z.string().max(1000),
  at: z.string(),
  read: z.boolean(),
  link: ItemLinkSchema.nullable(),
  projectId: z.string().nullable(),
  environmentKey: z.string().regex(ENVIRONMENT_KEY_PATTERN).nullable(),
});
