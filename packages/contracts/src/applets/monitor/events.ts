import { z } from 'zod';

import { event } from '#contracts/catalog';
import { MonitorAlertSchema } from './alerts';
import { MonitorRebootSchema } from './changes';
import { MONITOR_ERROR_EVENT_MAX, MonitorErrorGroupSummarySchema } from './error-groups';
import { MONITOR_SAMPLE_VALUES_MAX, MonitorSampleValueSchema } from './health';
import { MONITOR_LOG_EVENT_MAX, MonitorLogEntrySchema } from './logs';
import { MonitorScanSchema } from './scans';
import { MonitorIdSchema, MonitorTimeSchema, MonitoredServerSchema } from './servers';

// Monitor applet design §4.13 (WP 16.1). A watched server outlives any window, so its state, errors and alerts are
// broadcast; samples and live log lines go only to the windows that focus the server or follow its logs.

export const MONITOR_EVENTS = {
  // At most once a second per server.
  'monitor.server.changed': event(z.object({ server: MonitoredServerSchema }), 'broadcast'),
  // To windows that focus the server (monitor.servers.focus).
  'monitor.health.sample': event(
    z.object({
      serverId: MonitorIdSchema,
      at: MonitorTimeSchema,
      values: z.array(MonitorSampleValueSchema).max(MONITOR_SAMPLE_VALUES_MAX),
    }),
    'origin',
  ),
  // To windows with live logs on (monitor.logs.live); lines past the cap are counted in `dropped`.
  'monitor.logs.appended': event(
    z.object({
      serverId: MonitorIdSchema,
      entries: z.array(MonitorLogEntrySchema).max(MONITOR_LOG_EVENT_MAX),
      dropped: z.number().int().nonnegative(),
    }),
    'origin',
  ),
  // At most once every 5 seconds per server.
  'monitor.errors.changed': event(
    z.object({
      serverId: MonitorIdSchema,
      groups: z.array(MonitorErrorGroupSummarySchema).max(MONITOR_ERROR_EVENT_MAX),
    }),
    'broadcast',
  ),
  'monitor.alert.changed': event(z.object({ alert: MonitorAlertSchema }), 'broadcast'),
  // Phase 2 (2.59.0): a scan started, moved on a step, or ended. A scan runs whether a window shows it or not.
  'monitor.scan.changed': event(z.object({ scan: MonitorScanSchema }), 'broadcast'),
  // Phase 3 (2.61.0): a reboot moved on (scheduled, down, back, checked), whichever window started it.
  'monitor.reboot.changed': event(z.object({ reboot: MonitorRebootSchema }), 'broadcast'),
} as const;
