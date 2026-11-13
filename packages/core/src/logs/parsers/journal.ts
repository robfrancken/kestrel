import { z } from 'zod';

import { levelFromWords, levelOfPriority } from '../levels';
import { readTime } from '../time';
import { entry, genericEntry, singleLine } from './common';

// The journal (monitor design §4.4–§4.5): `journalctl -o json`, one record a line. PRIORITY 0–7 maps to the scale, a
// MESSAGE given as bytes is decoded as UTF-8 with replacement, and a multi-line MESSAGE keeps its first line as the
// message and the rest as the detail. Only the fields read here are kept, each bounded; a line that isn't such a record
// is kept as a generic line.

const RecordSchema = z.object({
  MESSAGE: z
    .union([z.string(), z.array(z.number().int().min(0).max(255)).max(1024 * 1024), z.null()])
    .optional(),
  PRIORITY: z
    .string()
    .regex(/^[0-7]$/)
    .optional(),
  _SYSTEMD_UNIT: z.string().max(256).optional(),
  SYSLOG_IDENTIFIER: z.string().max(256).optional(),
  __REALTIME_TIMESTAMP: z
    .string()
    .regex(/^\d{1,20}$/)
    .optional(),
  __CURSOR: z.string().max(1024).optional(),
});

const decoder = new TextDecoder('utf-8', { fatal: false });
/** A cursor as journalctl writes one (`s=…;i=…;b=…`): the next read hands it back to `--after-cursor`. */
const CURSOR = /^[A-Za-z0-9=;_-]{1,1024}$/;

export const journal = singleLine((line, ctx) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  const record = RecordSchema.safeParse(parsed);
  if (!record.success) return genericEntry(line, ctx);
  const { MESSAGE, PRIORITY, _SYSTEMD_UNIT, SYSLOG_IDENTIFIER, __REALTIME_TIMESTAMP, __CURSOR } = record.data;
  const text = Array.isArray(MESSAGE) ? decoder.decode(Uint8Array.from(MESSAGE)) : (MESSAGE ?? '');
  const newline = text.indexOf('\n');
  const message = newline < 0 ? text : text.slice(0, newline);
  const ms = __REALTIME_TIMESTAMP === undefined ? Number.NaN : Number(__REALTIME_TIMESTAMP) / 1000;
  const time =
    Number.isFinite(ms) && ms > 0 && ms < 8.64e15
      ? { at: new Date(ms).toISOString(), approx: false }
      : readTime(ctx);
  return entry(
    time,
    PRIORITY === undefined ? levelFromWords(message) : levelOfPriority(Number(PRIORITY)),
    message,
    {
      detail: newline < 0 ? null : text.slice(newline + 1),
      unit: _SYSTEMD_UNIT ?? SYSLOG_IDENTIFIER ?? null,
      ...(__CURSOR !== undefined && CURSOR.test(__CURSOR) ? { cursor: __CURSOR } : {}),
    },
  );
});
