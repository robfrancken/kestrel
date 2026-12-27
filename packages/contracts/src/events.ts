import { z } from 'zod';

import { ACCOUNTS_EVENTS } from './accounts';
import { CODE_EVENTS } from './applets/code/events';
import { SITES_EVENTS } from './applets/sites/events';
import { REVIEW_EVENTS } from './applets/review/events';
import { DEPLOY_EVENTS } from './applets/deploy/events';
import { MONITOR_EVENTS } from './applets/monitor/events';
import { CAPTURE_EVENTS } from './capture';
import { MCP_EVENTS } from './mcp';
import { AI_EVENTS } from './ai';
import { PLUGINS_EVENTS } from './plugins';
import { SYNC_EVENTS } from './sync';
import { event, type PayloadOf } from './catalog';
import { ConnectionStateSchema } from './connections';
import { ConsoleEntrySchema } from './console';
import { SuiteErrorSchema } from './errors';
import { ObjectRefSchema } from './objects';
import { SuiteNotificationSchema } from './notifications';
import { PromptRequestSchema } from './prompts';
import { QueryProgressSchema, ResultInfoSchema } from './results';
import { SessionStateSchema } from './sessions';
import { SNAPSHOTS_EVENTS } from './snapshots';
import { SettingKeySchema, SettingsSchema } from './settings';
import { CustomThemeIdSchema } from './themes';
import { TimelineEventSchema } from './timeline';
import { JobUnitSchema } from './transfer';

// Spec 02 §4.4 and §5: every core event, its payload, and its routing. Broadcast events go to every connected window;
// origin-routed events go to the window whose request caused them.

export const CORE_EVENTS = {
  'settings.changed': event(
    z.object({ settings: SettingsSchema, keys: z.array(SettingKeySchema) }),
    'broadcast',
  ),
  'connection.state': event(
    z.object({
      connectionId: z.string(),
      state: ConnectionStateSchema,
      error: SuiteErrorSchema.nullable(),
      detail: z.string().optional(),
    }),
    'broadcast',
  ),
  'session.state': event(SessionStateSchema, 'broadcast'),
  'schema.invalidated': event(
    z.object({
      connectionId: z.string(),
      database: z.string().nullable(),
      schema: z.string().nullable(),
      ref: ObjectRefSchema.nullable(),
    }),
    'broadcast',
  ),
  'console.entry': event(ConsoleEntrySchema, 'broadcast'),
  // Suite integration design §4.1–§4.2
  'projects.changed': event(
    z.object({
      projectId: z.string(),
      reason: z.enum(['record', 'links', 'file', 'detected', 'removed']),
    }),
    'broadcast',
  ),
  'servers.changed': event(
    z.object({ serverId: z.string(), reason: z.enum(['created', 'updated', 'removed']) }),
    'broadcast',
  ),
  // Theming design §5: a custom theme file was added, changed or removed.
  'themes.changed': event(
    z.object({ id: CustomThemeIdSchema, reason: z.enum(['added', 'changed', 'removed']) }),
    'broadcast',
  ),
  // Suite principles and shell §6 and §7: a timeline entry was recorded; a notification was posted.
  'timeline.appended': event(z.object({ event: TimelineEventSchema }), 'broadcast'),
  'notification.posted': event(z.object({ notification: SuiteNotificationSchema }), 'broadcast'),
  'prompt.request': event(PromptRequestSchema, 'origin'),
  'prompt.cancelled': event(z.object({ promptId: z.string() }), 'origin'),
  'query.statementStarted': event(
    z.object({ runId: z.string(), index: z.number().int(), startedAt: z.string() }),
    'origin',
  ),
  // WP 5.5 (2.46.0): the server's progress while the statement runs, from a driver that reports it; at most 4 per
  // second per statement.
  'query.statementProgress': event(
    z.object({ runId: z.string(), index: z.number().int(), progress: QueryProgressSchema }),
    'origin',
  ),
  'query.resultOpened': event(
    z.object({ runId: z.string(), index: z.number().int(), result: ResultInfoSchema }),
    'origin',
  ),
  // At most 10 per second per result.
  'query.resultProgress': event(z.object({ resultId: z.string(), rowCount: z.number().int() }), 'origin'),
  'query.statementFinished': event(
    z.object({
      runId: z.string(),
      index: z.number().int(),
      status: z.enum(['ok', 'error', 'cancelled', 'skipped']),
      durationMs: z.number(),
      rowsAffected: z.number().nullable(),
      notices: z.array(z.string()),
      error: SuiteErrorSchema.nullable(),
      resultId: z.string().nullable(),
      command: z.string().nullable(),
      // WP 4.1 for WP 5.13: the core inlined the parameters as literals (the driver can't bind them); the UI says so.
      paramsInlined: z.boolean().optional(),
    }),
    'origin',
  ),
  'query.runFinished': event(
    z.object({ runId: z.string(), status: z.enum(['ok', 'error', 'cancelled']), durationMs: z.number() }),
    'origin',
  ),
  // At most 4 per second.
  'job.progress': event(
    z.object({
      jobId: z.string(),
      processed: z.number(),
      total: z.number().nullable(),
      unit: JobUnitSchema,
      message: z.string().optional(),
    }),
    'origin',
  ),
  'job.finished': event(
    z.object({
      jobId: z.string(),
      status: z.enum(['ok', 'error', 'cancelled']),
      error: SuiteErrorSchema.nullable(),
      summary: z.string().nullable(),
      outputPath: z.string().nullable(),
    }),
    'origin',
  ),
  // Run-code design §3.4 and §5.
  ...CODE_EVENTS,
  // Local sites design §4.2.
  ...SITES_EVENTS,
  // Review design §3.6.
  ...ACCOUNTS_EVENTS,
  ...REVIEW_EVENTS,
  // Deploy applet design §3.8.
  ...DEPLOY_EVENTS,
  // Monitor applet design §4.13 (WP 16.1).
  ...MONITOR_EVENTS,
  // Capture and snapshot design §8.2 and §16.2.
  ...CAPTURE_EVENTS,
  ...SNAPSHOTS_EVENTS,
  // WP 5.18 (2.39.0).
  ...MCP_EVENTS,
  // WPs 5.16 and 5.17 (2.42.0).
  ...AI_EVENTS,
  // WP 5.20 (2.47.0): sync's status; and, for every writer (a window, an import, sync), that connections, groups or
  // their secrets changed, or saved queries or their folders did, so each window reloads its lists.
  ...SYNC_EVENTS,
  // WP 5.2 (2.48.0): installed drivers changed, and an install's progress.
  ...PLUGINS_EVENTS,
  'connections.changed': event(z.strictObject({}), 'broadcast'),
  // 2.84.0: the connections agents proposed changed (one arrived, was dismissed, saved or expired); each window reads
  // connections.proposals.list again. Nothing about a proposal travels in the event.
  'connections.proposals.changed': event(z.strictObject({}), 'broadcast'),
  'savedQueries.changed': event(z.strictObject({}), 'broadcast'),
} as const;

export type CoreEventName = keyof typeof CORE_EVENTS;

/** event name → payload (spec 02 §1, "CoreEvents"). */
export type CoreEvents = { [E in CoreEventName]: PayloadOf<typeof CORE_EVENTS, E> };
export type EventPayload<E extends CoreEventName> = CoreEvents[E];

type EventsRoutedAs<R> = {
  [E in CoreEventName]: (typeof CORE_EVENTS)[E]['routing'] extends R ? E : never;
}[CoreEventName];
export type BroadcastEvent = EventsRoutedAs<'broadcast'>;
export type RoutedEvent = EventsRoutedAs<'origin'>;
