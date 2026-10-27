import { z } from 'zod';

import {
  CAPTURE_EXCEPTIONS_MAX,
  CAPTURE_JOBS_MAX,
  CAPTURE_LOGS_MAX,
  CAPTURE_MAIL_MAX,
  CAPTURE_PATH_MAX,
  CAPTURE_QUERIES_MAX,
  CAPTURED_REQUEST_ID_PATTERN,
  CapturedExceptionSchema,
  CapturedJobSchema,
  CapturedLogSchema,
  CapturedMailSchema,
  CapturedQuerySchema,
} from '@suite/contracts';

// A spool line of the Laravel hook (capture and snapshot design §3.2, §4.3, WP 13.20c): the app record of one request,
// as Recorder.php and Spool.php write it and the capture service (WP 13.20d) reads it. A spool line is untrusted: the
// site's own code runs in the process that writes it, and a fork's code is the site's code. So a line is read only as
// framed, under its cap, and against this strict schema, built from the contract's own item schemas; anything else is
// dropped, and nothing in it is redacted yet (the core does that next, §5.1).

/** What starts a line; it ends with `\n`. JSON escapes both, so neither appears inside one. */
export const SPOOL_RECORD_SEPARATOR = '\u001e';
/** A longer line is cut and counted as dropped (§4.3). */
export const SPOOL_LINE_MAX_BYTES = 4 * 1024 * 1024;
/** A longer spool file is cut and counted as dropped (§4.3). */
export const SPOOL_FILE_MAX_BYTES = 64 * 1024 * 1024;

export const SpoolLineSchema = z
  .object({
    v: z.literal(1),
    requestId: z.string().regex(CAPTURED_REQUEST_ID_PATTERN),
    /** `X-Suite-Via: share-recorded`: a share's visitor the user chose to record (§5.4). */
    shared: z.boolean(),
    method: z.string().min(1).max(16),
    path: z.string().max(CAPTURE_PATH_MAX),
    startedAt: z.string().max(64),
    ms: z.number().nonnegative(),
    memoryPeakBytes: z.number().int().nonnegative(),
    status: z.number().int().min(100).max(999).nullable(),
    route: z
      .object({ name: z.string().max(256).nullable(), uri: z.string().max(CAPTURE_PATH_MAX) })
      .strict()
      .nullable(),
    queries: z.array(CapturedQuerySchema.strict()).max(CAPTURE_QUERIES_MAX),
    logs: z.array(CapturedLogSchema.strict()).max(CAPTURE_LOGS_MAX),
    exceptions: z.array(CapturedExceptionSchema.strict()).max(CAPTURE_EXCEPTIONS_MAX),
    mail: z.array(CapturedMailSchema.strict()).max(CAPTURE_MAIL_MAX),
    jobs: z.array(CapturedJobSchema.strict()).max(CAPTURE_JOBS_MAX),
    truncated: z
      .object({
        queries: z.boolean(),
        logs: z.boolean(),
        exceptions: z.boolean(),
        mail: z.boolean(),
        jobs: z.boolean(),
      })
      .strict(),
  })
  .strict();

export type SpoolLine = z.infer<typeof SpoolLineSchema>;

/** One line's text, its separator first and its newline cut off: the record, or null for anything else. */
export function parseSpoolLine(line: string): SpoolLine | null {
  if (!line.startsWith(SPOOL_RECORD_SEPARATOR) || Buffer.byteLength(line) > SPOOL_LINE_MAX_BYTES) return null;
  let json: unknown;
  try {
    json = JSON.parse(line.slice(SPOOL_RECORD_SEPARATOR.length));
  } catch {
    return null;
  }
  const parsed = SpoolLineSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/** The lines one read parses; the rest are counted as dropped without being read (review of #359). */
export const SPOOL_LINES_PER_READ = 2000;

/**
 * A spool file's text as its records, and how many lines were dropped: not framed, past the cap, not a record, or past
 * SPOOL_LINES_PER_READ. A last line without its newline is still being written, so it is left for the next read (`rest`).
 */
export function readSpool(text: string): { records: SpoolLine[]; dropped: number; rest: string } {
  const records: SpoolLine[] = [];
  let dropped = 0;
  let parsed = 0;
  let start = 0;
  for (let end = text.indexOf('\n', start); end !== -1; start = end + 1, end = text.indexOf('\n', start)) {
    if (end === start) continue;
    if (parsed >= SPOOL_LINES_PER_READ) {
      dropped += 1;
      continue;
    }
    parsed += 1;
    const record = parseSpoolLine(text.slice(start, end));
    if (record === null) dropped += 1;
    else records.push(record);
  }
  return { records, dropped, rest: text.slice(start) };
}
