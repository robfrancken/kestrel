import { z } from 'zod';

import { hasControl, utf8Text } from '#contracts/text';
import { MonitorIdSchema, MonitorNameSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.4–§4.5 and MON-7 to MON-11 (WP 16.1): log sources discovered per service, and the lines
// read from them, parsed, redacted before they are stored, and kept on this computer. Everything here is the server's
// own text after redaction: render it as text, never as HTML, and never put it in a notification or the core's log.

/** Each parser (MON-9); `generic` is the fallback. */
export const MONITOR_LOG_KINDS = [
  'nginxAccess',
  'nginxError',
  'phpFpm',
  'laravel',
  'mysql',
  'postgresql',
  'redis',
  'journal',
  'auth',
  'supervisor',
  'worker',
  'docker',
  'generic',
] as const;
export type MonitorLogKind = (typeof MONITOR_LOG_KINDS)[number];
export const MonitorLogKindSchema = z.enum(MONITOR_LOG_KINDS);

export const MONITOR_LOG_ORIGINS = ['file', 'journal', 'docker'] as const;
export type MonitorLogOrigin = (typeof MONITOR_LOG_ORIGINS)[number];

/** Why a source can't be read, each with its fix on the page (MON-7). */
export const MONITOR_LOG_SOURCE_REASONS = [
  'missing',
  'admGroup',
  'journalGroup',
  'sudoRequired',
  'unsafeLogPath',
  'unusualPath',
  'unreadable',
] as const;
export type MonitorLogSourceReason = (typeof MONITOR_LOG_SOURCE_REASONS)[number];

/** Levels from 0 (debug) to 5 (critical); `minLevel` filters on them. */
export const MONITOR_LOG_LEVELS = [0, 1, 2, 3, 4, 5] as const;
export type MonitorLogLevel = (typeof MONITOR_LOG_LEVELS)[number];
export const MonitorLogLevelSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);

export const MONITOR_LOG_SOURCES_MAX = 200;
/** A stored line's message and detail (a stack trace, a multi-line record), after redaction. */
export const MONITOR_LOG_MESSAGE_BYTES = 4 * 1024;
export const MONITOR_LOG_DETAIL_BYTES = 32 * 1024;
export const MONITOR_LOG_PAGE_MAX = 500;
/** Lines one `monitor.logs.appended` event carries; the rest are counted in `dropped`. */
export const MONITOR_LOG_EVENT_MAX = 500;
export const MONITOR_LOG_SEARCH_TEXT_MAX = 256;

/** An absolute path on the server, as `monitor.logs.addSource` takes it: no control characters, no `..` segment. */
export const MonitorLogPathSchema = z
  .string()
  .min(2)
  .max(4096)
  .refine((path) => path.startsWith('/'), 'An absolute path')
  .refine((path) => !hasControl(path), 'No control characters')
  .refine((path) => !path.split('/').includes('..'), 'No .. segments');

export interface MonitorLogSource {
  id: string;
  kind: MonitorLogKind;
  origin: MonitorLogOrigin;
  label: string;
  locator: string; // a path, a unit or a container, for people
  enabled: boolean;
  root: boolean; // read through sudo
  available: boolean;
  reason: MonitorLogSourceReason | null;
  lastReadAt: string | null;
  skippedBytes: number; // past the read budget (MON-8)
  maskedBy: 'env' | 'shape'; // the app's .env values masked on the server, or shape redaction alone
}

export const MonitorLogSourceSchema = z.object({
  id: MonitorIdSchema,
  kind: MonitorLogKindSchema,
  origin: z.enum(MONITOR_LOG_ORIGINS),
  label: MonitorNameSchema,
  locator: z.string().max(4096),
  enabled: z.boolean(),
  root: z.boolean(),
  available: z.boolean(),
  reason: z.enum(MONITOR_LOG_SOURCE_REASONS).nullable(),
  lastReadAt: MonitorTimeSchema.nullable(),
  skippedBytes: z.number().int().nonnegative(),
  maskedBy: z.enum(['env', 'shape']),
});

export interface MonitorLogEntry {
  id: string;
  at: string;
  approx: boolean; // the line had no time of its own: when it was read
  sourceId: string;
  level: MonitorLogLevel;
  message: string;
  detail: string | null;
  groupId: string | null;
  release: string | null; // the live release when it was read (Phase 2 marks deploys)
}

export const MonitorLogEntrySchema = z.object({
  id: MonitorIdSchema,
  at: MonitorTimeSchema,
  approx: z.boolean(),
  sourceId: MonitorIdSchema,
  level: MonitorLogLevelSchema,
  message: utf8Text(MONITOR_LOG_MESSAGE_BYTES, 'A log message'),
  detail: utf8Text(MONITOR_LOG_DETAIL_BYTES, 'A log detail').nullable(),
  groupId: MonitorIdSchema.nullable(),
  release: MonitorNameSchema.nullable(),
});

/** `text` goes to full-text search as quoted terms, never as query syntax. */
export interface MonitorLogFilter {
  text?: string;
  sourceIds?: string[];
  minLevel?: MonitorLogLevel;
  from?: string;
  to?: string;
  groupId?: string;
}

export const MonitorLogFilterSchema = z.object({
  text: z
    .string()
    .max(MONITOR_LOG_SEARCH_TEXT_MAX)
    .refine((text) => !hasControl(text), 'No control characters')
    .optional(),
  sourceIds: z.array(MonitorIdSchema).max(MONITOR_LOG_SOURCES_MAX).optional(),
  minLevel: MonitorLogLevelSchema.optional(),
  from: MonitorTimeSchema.optional(),
  to: MonitorTimeSchema.optional(),
  groupId: MonitorIdSchema.optional(),
});
