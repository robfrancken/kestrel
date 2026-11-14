import { z } from 'zod';

import { method, VoidResult } from '#contracts/catalog';
import { RestartUnitsSchema, UpdatesSelectionSchema } from '#contracts/server-changes/maintenance';
import { withServerEmailSecret, withServerUrlSecret } from '#contracts/server-changes/secrets';
import { MonitorWebhookFormatSchema } from '#contracts/server-changes/watcher';
import {
  MonitorAlertSchema,
  MonitorAlertStateSchema,
  MONITOR_ALERTS_PAGE_MAX,
  MONITOR_SWITCHABLE_RULES,
} from './alerts';
import {
  MonitorApplySchema,
  MonitorChangePlanSchema,
  MonitorJobStartedSchema,
  MonitorRebootSchema,
} from './changes';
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
import { MonitorEolListSchema } from './eol';
import { MonitorFeedSchema, MonitorFeedsStatusSchema } from './feeds';
import {
  MONITOR_INVENTORY_PAGE_MAX,
  MONITOR_INVENTORY_QUERY_MAX,
  MONITOR_PACKAGE_CHECKS,
  MonitorInventoryItemSchema,
  MonitorScopeSchema,
} from './inventory';
import { MONITOR_SCANS_KEPT, MonitorScanSchema, MonitorScanTargetSchema } from './scans';
import { MonitorCertificatesSchema, MonitorHardeningSchema } from './security';
import {
  MONITOR_VULNS_PAGE_MAX,
  MonitorFindingStatusSchema,
  MonitorIgnoreReasonSchema,
  MonitorVulnCountsSchema,
  MonitorVulnDetailSchema,
  MonitorVulnFindingSchema,
  MonitorVulnSeveritySchema,
} from './vulns';

import { MonitorChannelSchema, MonitorWatcherSchema } from './watcher';
import { MONITOR_SITES_MAX, MonitorSiteSchema } from './sites';
// Monitor applet design §4.13: the methods, Phase 1's (WP 16.1, built in WP 16.5), Phase 2's (WP 16.9, built in WPs
// 16.10–16.13) and Phase 3's (WP 16.17, built in WPs 16.18–16.20). The core answers UNSUPPORTED until each is built;
// the mock answers them all. Unwatched or unknown ids are NOT_FOUND; refusals are INVALID_INPUT with a `data.reason`
// from MONITOR_REFUSALS; a feed turned off is EGRESS_DENIED; checks fail with SSH_*, TIMEOUT, CANCELLED, TOOL_FAILED
// (never the server's stderr) or PROMPT_CANCELLED; an apply whose plan changed or expired is PREVIEW_REQUIRED. No
// method prompts: a check that would is `needsSignIn`.

const IMPL = '16.5';
const serverId = MonitorIdSchema;
const byServer = z.object({ serverId });
const cursor = z.string().min(1).max(512);
const nextCursor = cursor.nullable();

/** monitor.inventory.list's filters: a scope, a name to look for, a check state, a page. */
function inventoryFilters() {
  return {
    scope: MonitorScopeSchema.optional(),
    query: z.string().min(1).max(MONITOR_INVENTORY_QUERY_MAX).optional(),
    check: z.enum(MONITOR_PACKAGE_CHECKS).optional(),
    cursor: cursor.optional(),
  };
}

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

  // ── Phase 2 (2.59.0): vulnerabilities, inventory, end of life, hardening and certificates (§4.6–§4.8) ───────────
  // The feeds' state; each is on only while its setting is (MON-20).
  'monitor.feeds.status': method(z.object({}), MonitorFeedsStatusSchema, '16.11'),
  // Refresh now; EGRESS_DENIED while its setting is off, RATE_LIMITED on OSV's 429. The last data stays on a failure.
  'monitor.feeds.refresh': method(z.object({ feed: MonitorFeedSchema }), VoidResult, '16.11'),
  // A scan of a server or the local Project; its progress arrives as monitor.scan.changed.
  'monitor.scans.run': method(MonitorScanTargetSchema, z.object({ scanId: MonitorIdSchema }), '16.10'),
  'monitor.scans.get': method(z.object({ scanId: MonitorIdSchema }), MonitorScanSchema, '16.10'),
  // The last 30 scans of a server or a Project, newest first.
  'monitor.scans.list': method(
    MonitorScanTargetSchema,
    z.object({ scans: z.array(MonitorScanSchema).max(MONITOR_SCANS_KEPT) }),
    '16.10',
  ),
  // What the last scan found installed, with whether each package was checked or is private (MON-21).
  'monitor.inventory.list': method(
    z.union([
      z.strictObject({ serverId, ...inventoryFilters() }),
      z.strictObject({ projectId: MonitorIdSchema, ...inventoryFilters() }),
    ]),
    z.object({ items: z.array(MonitorInventoryItemSchema).max(MONITOR_INVENTORY_PAGE_MAX), nextCursor }),
    '16.10',
  ),
  // Most severe first; across watched servers and the open Project without a target. `counts` are the target's open
  // findings by severity, whatever the page holds.
  'monitor.vulns.list': method(
    z
      .object({
        serverId: serverId.optional(),
        projectId: MonitorIdSchema.optional(),
        scope: MonitorScopeSchema.optional(),
        minSeverity: MonitorVulnSeveritySchema.optional(),
        status: MonitorFindingStatusSchema.optional(),
        cursor: cursor.optional(),
      })
      .refine((params) => params.serverId === undefined || params.projectId === undefined, {
        message: 'A server or a Project, not both',
        path: ['projectId'],
      }),
    z.object({
      findings: z.array(MonitorVulnFindingSchema).max(MONITOR_VULNS_PAGE_MAX),
      counts: MonitorVulnCountsSchema,
      nextCursor,
    }),
    '16.11',
  ),
  'monitor.vulns.get': method(z.object({ findingId: MonitorIdSchema }), MonitorVulnDetailSchema, '16.11'),
  // On this computer, or for the team in the project file's `monitor.ignore` (INVALID_INPUT noProject without one).
  'monitor.vulns.ignore': method(
    z.object({
      findingId: MonitorIdSchema,
      reason: MonitorIgnoreReasonSchema,
      until: MonitorTimeSchema.optional(),
      team: z.boolean(),
    }),
    VoidResult,
    '16.11',
  ),
  'monitor.vulns.unignore': method(z.object({ findingId: MonitorIdSchema }), VoidResult, '16.11'),
  'monitor.hardening.list': method(byServer, MonitorHardeningSchema, '16.13'),
  'monitor.certificates.list': method(byServer, MonitorCertificatesSchema, '16.13'),
  // The OS release and the runtimes of a server, or the local Project's runtimes (MON-25).
  'monitor.eol.list': method(MonitorScanTargetSchema, MonitorEolListSchema, '16.12'),

  // ── Phase 3 (2.61.0): upkeep through {applet.deploy}'s engine, the watcher and its channels (§4.9, §4.10) ──────────
  // Each `plan` reads the server, plans {applet.deploy}'s change set through the server-changes seam and registers it
  // as the approval's preview; each `apply` walks its rung for the plan the user saw (PREVIEW_REQUIRED `mismatch` or
  // `expired`), then starts the engine's job. A plan is made by a login with root or passwordless sudo: the watched
  // record, else another saved record of the same machine, else INVALID_INPUT `sudoRequired`.
  // Updates (MON-32): every pending security update, every update, or these packages, pinned to the simulated
  // versions; INVALID_INPUT `noApt`, `noUpdates` or `updatesWouldRemove`. The job simulates again before installing.
  'monitor.updates.plan': method(
    z.object({ serverId, packages: UpdatesSelectionSchema }),
    MonitorChangePlanSchema,
    '16.19',
  ),
  'monitor.updates.apply': method(MonitorApplySchema, MonitorJobStartedSchema, '16.19'),
  // A reboot (MON-33), a minute ahead; the core then waits for it and checks it, as monitor.reboot.changed says.
  // `cancel` runs within that minute (INVALID_INPUT `noRebootScheduled` otherwise); `get` is the latest, or null.
  'monitor.reboot.plan': method(byServer, MonitorChangePlanSchema, '16.19'),
  'monitor.reboot.apply': method(MonitorApplySchema, MonitorJobStartedSchema, '16.19'),
  'monitor.reboot.cancel': method(byServer, VoidResult, '16.19'),
  'monitor.reboot.get': method(byServer, MonitorRebootSchema.nullable(), '16.19'),
  // Restart services needrestart lists (MON-34): INVALID_INPUT `unitNotRestartable` for one the server doesn't.
  'monitor.restart.plan': method(
    z.object({ serverId, units: RestartUnitsSchema }),
    MonitorChangePlanSchema,
    '16.19',
  ),
  'monitor.restart.apply': method(MonitorApplySchema, MonitorJobStartedSchema, '16.19'),
  // The watcher (MON-35): `plan` installs it, or rewrites its config, with the app's rules and these channels on;
  // `remove` plans taking it away. INVALID_INPUT `watcherNeedsAccess` without the monitor login, `channelMissing` for
  // a channel on without its address, `sendmailMissing` for e-mail without sendmail.
  'monitor.watcher.get': method(byServer, MonitorWatcherSchema, '16.20'),
  'monitor.watcher.plan': method(
    z.object({ serverId, channels: z.strictObject({ webhook: z.boolean(), email: z.boolean() }) }),
    MonitorChangePlanSchema,
    '16.20',
  ),
  'monitor.watcher.remove': method(byServer, MonitorChangePlanSchema, '16.20'),
  'monitor.watcher.apply': method(MonitorApplySchema, MonitorJobStartedSchema, '16.20'),
  // Write-only (MON-36): the core encrypts the address and answers nothing; the watcher's next change set writes it
  // on the Server, and its hash binds a salted digest of it, so a set after the plan makes the apply PREVIEW_REQUIRED
  // `mismatch`. `clear` forgets one; a watcher with that channel on then needs a new plan.
  'monitor.channels.setWebhook': method(
    withServerUrlSecret({ serverId, format: MonitorWebhookFormatSchema }),
    VoidResult,
    '16.20',
  ),
  'monitor.channels.setEmail': method(withServerEmailSecret({ serverId }), VoidResult, '16.20'),
  'monitor.channels.clear': method(
    z.object({ serverId, channel: MonitorChannelSchema }),
    VoidResult,
    '16.20',
  ),

  // ── Server observability (2.63.0): site checks (WP 16.22) ─────────────────────────────────────────────────────────
  // Each site the server serves, with its check's paths and its last answer; none before discovery found one.
  'monitor.sites.list': method(
    byServer,
    z.object({ sites: z.array(MonitorSiteSchema).max(MONITOR_SITES_MAX) }),
    '16.22',
  ),
} as const;
