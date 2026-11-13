import { z } from 'zod';

import { method, VoidResult } from '#contracts/catalog';
import {
  MonitorAlertSchema,
  MonitorAlertStateSchema,
  MONITOR_ALERTS_PAGE_MAX,
  MONITOR_SWITCHABLE_RULES,
} from './alerts';
import {
  MONITOR_ERROR_PAGE_MAX,
  MONITOR_ERROR_SORTS,
  MonitorErrorGroupSchema,
  MonitorErrorGroupSummarySchema,
  MonitorErrorStatusSchema,
} from './error-groups';
import {
  MONITOR_SERIES_METRICS_MAX,
  MONITOR_SERIES_POINTS_MAX,
  MonitorMetricSchema,
  MonitorSeriesSchema,
} from './health';
import {
  MONITOR_LOG_PAGE_MAX,
  MONITOR_LOG_SOURCES_MAX,
  MonitorLogEntrySchema,
  MonitorLogFilterSchema,
  MonitorLogKindSchema,
  MonitorLogPathSchema,
  MonitorLogSourceSchema,
} from './logs';
import {
  MONITOR_CHECK_KINDS,
  MonitorCheckKindSchema,
  MonitorIdSchema,
  MonitorMutedUntilSchema,
  MonitorServerDetailSchema,
  MonitorServerListSchema,
  MonitorTimeSchema,
  MonitoredServerSchema,
} from './servers';
import { MONITOR_SERVICES_MAX, MonitorServiceSchema, MonitorUnitSchema } from './services';
import { MonitorUpdatesSchema } from './updates';

// Monitor applet design §4.13 (WP 16.1): the Phase 1 methods. The core implements them in WP 16.5 and answers
// UNSUPPORTED until then; the mock answers in WP 16.6. Unwatched or unknown ids are NOT_FOUND; refusals are
// INVALID_INPUT with a `data.reason` from MONITOR_REFUSALS; checks fail with SSH_*, TIMEOUT, CANCELLED, TOOL_FAILED
// (never the server's stderr) or PROMPT_CANCELLED. No method prompts: a check that would is `needsSignIn`.

const IMPL = '16.5';
const serverId = MonitorIdSchema;
const byServer = z.object({ serverId });
const cursor = z.string().min(1).max(512);
const nextCursor = cursor.nullable();

export const MONITOR_METHODS = {
  // The watched Servers, and the saved ones not watched yet. With a Project open the app filters by its links.
  'monitor.servers.list': method(z.object({}), MonitorServerListSchema, IMPL),
  // Starts watching, with a first check of every kind (MON-2). INVALID_INPUT sameMachineWatched names the other record.
  'monitor.servers.watch': method(byServer, MonitoredServerSchema, IMPL),
  // Ends every check; `deleteData` removes the server's local folder and alerts too.
  'monitor.servers.unwatch': method(z.object({ serverId, deleteData: z.boolean() }), VoidResult, IMPL),
  // Reads through another Server record of the same machine (INVALID_INPUT otherMachine otherwise).
  'monitor.servers.setLogin': method(
    z.object({ serverId, loginServerId: MonitorIdSchema }),
    MonitoredServerSchema,
    IMPL,
  ),
  'monitor.servers.get': method(byServer, MonitorServerDetailSchema, IMPL),
  // A window showing the server samples it every monitor.focusedSeconds; tied to the calling window.
  'monitor.servers.focus': method(byServer, VoidResult, IMPL),
  'monitor.servers.unfocus': method(byServer, VoidResult, IMPL),
  // Alerts are kept and shown, and nothing is notified, until `until`; null unmutes.
  'monitor.servers.mute': method(z.object({ serverId, until: MonitorMutedUntilSchema }), VoidResult, IMPL),
  // Removes the server's folder and alerts; watching goes on from empty.
  'monitor.servers.deleteData': method(byServer, VoidResult, IMPL),
  // Check now; results arrive as events. No `checks`: every kind.
  'monitor.servers.check': method(
    z.object({
      serverId,
      checks: z.array(MonitorCheckKindSchema).min(1).max(MONITOR_CHECK_KINDS.length).optional(),
    }),
    VoidResult,
    IMPL,
  ),
  // The finest tier whose points fit maxPoints (§4.12).
  'monitor.health.series': method(
    z.object({
      serverId,
      metrics: z.array(MonitorMetricSchema).min(1).max(MONITOR_SERIES_METRICS_MAX),
      from: MonitorTimeSchema,
      to: MonitorTimeSchema,
      maxPoints: z.number().int().min(1).max(MONITOR_SERIES_POINTS_MAX),
    }),
    MonitorSeriesSchema,
    IMPL,
  ),
  'monitor.services.list': method(byServer, z.array(MonitorServiceSchema).max(MONITOR_SERVICES_MAX), IMPL),
  // A pinned unit is watched (down after two failed checks) and listed even when it is fine.
  'monitor.services.pin': method(
    z.object({ serverId, unit: MonitorUnitSchema, pinned: z.boolean() }),
    VoidResult,
    IMPL,
  ),
  'monitor.logs.sources': method(
    byServer,
    z.array(MonitorLogSourceSchema).max(MONITOR_LOG_SOURCES_MAX),
    IMPL,
  ),
  'monitor.logs.setSource': method(
    z.object({ serverId, sourceId: MonitorIdSchema, enabled: z.boolean() }),
    VoidResult,
    IMPL,
  ),
  // A file source by path, read as the login only, never as root (MON-7). INVALID_INPUT unsafeLogPath.
  'monitor.logs.addSource': method(
    z.object({ serverId, path: MonitorLogPathSchema, kind: MonitorLogKindSchema }),
    MonitorLogSourceSchema,
    IMPL,
  ),
  // Added file sources only (INVALID_INPUT notRemovable otherwise).
  'monitor.logs.removeSource': method(z.object({ serverId, sourceId: MonitorIdSchema }), VoidResult, IMPL),
  // Newest first; `nextCursor` is the `cursor` of the following page.
  'monitor.logs.search': method(
    z.object({
      serverId,
      filter: MonitorLogFilterSchema,
      cursor: cursor.optional(),
      limit: z.number().int().min(1).max(MONITOR_LOG_PAGE_MAX).optional(),
    }),
    z.object({ entries: z.array(MonitorLogEntrySchema).max(MONITOR_LOG_PAGE_MAX), nextCursor }),
    IMPL,
  ),
  // Lines arrive as monitor.logs.appended while on; tied to the calling window.
  'monitor.logs.live': method(z.object({ serverId, on: z.boolean() }), VoidResult, IMPL),
  // Across watched servers without `serverId`.
  'monitor.errors.list': method(
    z.object({
      serverId: serverId.optional(),
      status: MonitorErrorStatusSchema.optional(),
      sort: z.enum(MONITOR_ERROR_SORTS).optional(),
      cursor: cursor.optional(),
    }),
    z.object({ groups: z.array(MonitorErrorGroupSummarySchema).max(MONITOR_ERROR_PAGE_MAX), nextCursor }),
    IMPL,
  ),
  'monitor.errors.get': method(z.object({ groupId: MonitorIdSchema }), MonitorErrorGroupSchema, IMPL),
  'monitor.errors.setStatus': method(
    z.object({ groupId: MonitorIdSchema, status: MonitorErrorStatusSchema }),
    VoidResult,
    IMPL,
  ),
  'monitor.updates.get': method(byServer, MonitorUpdatesSchema, IMPL),
  // Newest first, across watched servers without `serverId`.
  'monitor.alerts.list': method(
    z.object({
      serverId: serverId.optional(),
      state: MonitorAlertStateSchema.optional(),
      cursor: cursor.optional(),
    }),
    z.object({ alerts: z.array(MonitorAlertSchema).max(MONITOR_ALERTS_PAGE_MAX), nextCursor }),
    IMPL,
  ),
  // Still evaluated while snoozed; notified again after `until` if still firing.
  'monitor.alerts.snooze': method(
    z.object({ alertId: MonitorIdSchema, until: MonitorTimeSchema }),
    VoidResult,
    IMPL,
  ),
  // A rule's switch for one server; `hostKeyChanged` is always on, so it isn't offered.
  'monitor.rules.setForServer': method(
    z.object({ serverId, ruleId: z.enum(MONITOR_SWITCHABLE_RULES), enabled: z.boolean() }),
    VoidResult,
    IMPL,
  ),
} as const;
