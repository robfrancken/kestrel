import { z } from 'zod';

import { ManagedDriftSchema, type ManagedDrift } from '#contracts/server-changes/operations';
import {
  MonitorWatcherConfigSchema,
  MonitorWebhookFormatSchema,
  type MonitorWatcherConfig,
  type MonitorWebhookFormat,
} from '#contracts/server-changes/watcher';
import { MonitorTimeSchema } from './servers';

// Monitor applet design §4.10, MON-35–MON-37 (2.61.0; WP 16.20 builds it): a Server's watcher as the app sees it.
// Its config as installed, the drift of its managed files, when its timer last ran, and its channels: whether each
// one's address is set, and for the webhook its host alone and its format. No result, record or event carries the
// webhook URL or the e-mail address: monitor.channels.* take them write-only. What the watcher sent shows on the
// alerts it sent (`sentByWatcher`), so the app never notifies twice for one thing.

export const MONITOR_CHANNELS = ['webhook', 'email'] as const;
export type MonitorChannel = (typeof MONITOR_CHANNELS)[number];
export const MonitorChannelSchema = z.enum(MONITOR_CHANNELS);

/**
 * `access`: the monitor login is on the Server (the watcher runs as it). `sendmail`: /usr/sbin/sendmail exists, for
 * e-mail; null before a check read it. `drift`: the worst of its managed files', null when it isn't installed.
 */
export interface MonitorWatcher {
  installed: boolean;
  drift: ManagedDrift | null;
  config: MonitorWatcherConfig | null;
  lastRunAt: string | null;
  channels: {
    webhook: { set: boolean; host: string | null; format: MonitorWebhookFormat | null };
    email: { set: boolean };
  };
  sendmail: boolean | null;
  access: boolean;
}

export const MonitorWatcherSchema = z.object({
  installed: z.boolean(),
  drift: ManagedDriftSchema.nullable(),
  config: MonitorWatcherConfigSchema.nullable(),
  lastRunAt: MonitorTimeSchema.nullable(),
  channels: z.object({
    webhook: z.object({
      set: z.boolean(),
      host: z.string().max(253).nullable(),
      format: MonitorWebhookFormatSchema.nullable(),
    }),
    email: z.object({ set: z.boolean() }),
  }),
  sendmail: z.boolean().nullable(),
  access: z.boolean(),
});
