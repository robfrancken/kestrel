import { z } from 'zod';

import { utf8Text } from '#contracts/text';
import { DEPLOY_PROCESS_NAME_PATTERN, DEPLOY_WORKERS_MAX } from './recipe';
import { DeployRecordIdSchema, DeployTimeSchema } from './runs';

// Deploy Phase 4 plan §3.2 (2.36.0; DEPLOY-39): an environment's logs on its Server, read and followed, never stored.
// A source is one of a fixed list the core resolves from the environment, never a path a window sends: the app's
// log as the deploy login, and nginx's, PHP-FPM's and the workers' as root, by `sudo -n` per read, only from a folder
// only root can write and never through a link. Lines are masked on the Server with the `.env`'s values, redacted
// again by the core, cut at DEPLOY_LOG_LINE_MAX_BYTES and stripped of control characters but tab. Deploy markers come
// from deploy.releases.list's history, which CI deploys write too.

export const DEPLOY_LOG_SOURCE_KINDS = ['app', 'nginxAccess', 'nginxError', 'phpFpm', 'worker'] as const;
export type DeployLogSourceKind = (typeof DEPLOY_LOG_SOURCE_KINDS)[number];

/**
 * Why a source can't be read: the file isn't there, it needs root and the login has no passwordless sudo, it is a link
 * or sits in a folder someone besides root can write, or the environment has no site (nginx) or no PHP (PHP-FPM).
 */
export const DEPLOY_LOG_UNAVAILABLE_REASONS = [
  'missing',
  'sudoRequired',
  'unsafeLogPath',
  'noSite',
  'noPhp',
] as const;
export type DeployLogUnavailableReason = (typeof DEPLOY_LOG_UNAVAILABLE_REASONS)[number];

export const DEPLOY_LOG_LINE_MAX_BYTES = 4096;
/** The first read: at most the last 256 KiB of a source. */
export const DEPLOY_LOG_READ_MAX_BYTES = 256 * 1024;
export const DEPLOY_LOG_LINES_MAX = 2000;
/** Follows open at once per window. */
export const DEPLOY_LOG_FOLLOWS_MAX = 4;
/** A follow sends at most this much a second per source, and counts what it drops past it. */
export const DEPLOY_LOG_FOLLOW_BYTES_PER_SECOND = 64 * 1024;
/** A follow ends after this long; Keep following starts another. */
export const DEPLOY_LOG_FOLLOW_MAX_SECONDS = 1800;
export const DEPLOY_LOG_EVENT_LINES_MAX = 500;
/** The app, nginx's two, PHP-FPM's, and one per worker. */
export const DEPLOY_LOG_SOURCES_MAX = 4 + DEPLOY_WORKERS_MAX;

/** 'app', 'nginxAccess', 'nginxError', 'phpFpm', or 'worker:<name>' for one of the environment's workers. */
export type DeployLogSourceId = string;

export interface DeployLogSource {
  id: DeployLogSourceId;
  kind: DeployLogSourceKind;
  path: string; // where the core reads it, for people
  available: boolean;
  reason: DeployLogUnavailableReason | null;
}

/** One line: cut past DEPLOY_LOG_LINE_MAX_BYTES (`cut`), with its time when the core could read one from it. */
export interface DeployLogLine {
  text: string;
  cut: boolean;
  at: string | null;
}

/** `from`: the byte offset the first line starts at, to pass as `before` for older lines; `atStart`: none are older. */
export interface DeployLogRead {
  lines: DeployLogLine[];
  from: number;
  atStart: boolean;
}

/** Why a follow ended: its time ran out, or the source went away (deleted, its folder no longer safe). */
export const DEPLOY_LOG_FOLLOW_ENDINGS = ['timeout', 'gone'] as const;

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const worker = DEPLOY_PROCESS_NAME_PATTERN.source.replace(/^\^|\$$/g, '');

export const DeployLogSourceIdSchema = z
  .string()
  .regex(new RegExp(`^(?:app|nginxAccess|nginxError|phpFpm|worker:${worker})$`));
export const DeployLogSourceKindSchema = z.enum(DEPLOY_LOG_SOURCE_KINDS);
export const DeployLogUnavailableReasonSchema = z.enum(DEPLOY_LOG_UNAVAILABLE_REASONS);
export const DeployLogFollowIdSchema = DeployRecordIdSchema;

export const DeployLogSourceSchema = z.object({
  id: DeployLogSourceIdSchema,
  kind: DeployLogSourceKindSchema,
  path: z.string().max(1024),
  available: z.boolean(),
  reason: DeployLogUnavailableReasonSchema.nullable(),
});

export const DeployLogLineSchema = z.object({
  text: utf8Text(DEPLOY_LOG_LINE_MAX_BYTES, 'A log line'),
  cut: z.boolean(),
  at: DeployTimeSchema.nullable(),
});

export const DeployLogReadSchema = z.object({
  lines: z.array(DeployLogLineSchema).max(DEPLOY_LOG_LINES_MAX),
  from: z.number().int().nonnegative(),
  atStart: z.boolean(),
});

export const DeployLogLinesEventSchema = z.object({
  followId: DeployLogFollowIdSchema,
  lines: z.array(DeployLogLineSchema).max(DEPLOY_LOG_EVENT_LINES_MAX),
  dropped: z.number().int().nonnegative(),
  ended: z.enum(DEPLOY_LOG_FOLLOW_ENDINGS).nullable(),
});
