import { z } from 'zod';

import { levelByName } from '../levels';
import { numericTime, readTime } from '../time';
import type { LoggedException, ParsedEntry } from '../types';
import { entry, type LineParser } from './common';
import { fileAndLine, stackFrame, unescapeJson } from './php';

// Laravel's log (monitor design §4.5): `[2026-11-14 10:00:00] production.ERROR: message {context} [extra]` in UTC
// (Laravel's default) unless the line carries an offset, and Monolog's JSON lines. The `[stacktrace]`, its `#0 …`
// frames and the rest of a JSON context continue the entry. Once complete, its exception (class, message, file, line
// and frames) is read from `"exception":"[object] (Class(code: n): message at /path:line)` and the frames.

const HEADER =
  /^\[(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?)\] (\w{1,64})\.([A-Z]{1,16}): (.*)$/;
/** Where the context starts after the message: a JSON object or array, or Monolog's empty `[]`. */
const CONTEXT_STARTS = [' {"', ' []', ' {}', ' ["'];
const NO_CONTEXT = /^(?:\[\]|\{\})(?: (?:\[\]|\{\}))?$/;

function splitContext(rest: string): { message: string; context: string | null } {
  let at = -1;
  for (const start of CONTEXT_STARTS) {
    const found = rest.indexOf(start);
    if (found >= 0 && (at < 0 || found < at)) at = found;
  }
  if (at < 0) return { message: rest, context: null };
  const context = rest.slice(at + 1).trimEnd();
  return { message: rest.slice(0, at), context: NO_CONTEXT.test(context) ? null : context };
}

const MonologSchema = z.object({
  message: z.string(),
  level_name: z.string().max(16),
  datetime: z.string().max(64),
  context: z.unknown().optional(),
});
const MonologExceptionSchema = z.object({
  class: z.string().max(512),
  message: z.string(),
  file: z.string().max(4096).optional(),
  trace: z.array(z.string().max(4096)).max(200).optional(),
});

/** A Monolog JSON line, or null when the line isn't one. */
function monologLine(line: string, ctx: Parameters<LineParser['line']>[1]): ParsedEntry | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  const record = MonologSchema.safeParse(parsed);
  if (!record.success) return null;
  const { message, level_name: level, datetime, context } = record.data;
  const thrown = MonologExceptionSchema.safeParse(
    (context as { exception?: unknown } | undefined)?.exception,
  );
  const json = context === undefined ? 'null' : JSON.stringify(context);
  return entry(numericTime(datetime, 0, ctx) ?? readTime(ctx), levelByName(level), message, {
    detail: ['null', '{}', '[]'].includes(json) ? null : json,
    ...(thrown.success
      ? {
          exception: {
            class: thrown.data.class,
            message: thrown.data.message,
            ...fileAndLine(thrown.data.file ?? ''),
            frames: (thrown.data.trace ?? []).map((frame) => ({ ...fileAndLine(frame), call: null })),
          },
        }
      : {}),
  });
}

const OBJECT = '[object] (';
const THROWN = /^([A-Za-z_\\][\w\\]{0,511})\(code: [^)]{0,64}\): /;
const PLACE = /^ at (.{1,4096}):(\d{1,9})\)/;

/** The exception in a line-format context and the frames under it, or null. */
function contextException(detail: string): LoggedException | null {
  const at = detail.indexOf(OBJECT);
  if (at < 0) return null;
  const lines = detail.slice(at + OBJECT.length).split('\n');
  const head = THROWN.exec(lines[0]!);
  if (!head) return null;
  const body = lines[0]!.slice(head[0].length);
  const where = body.lastIndexOf(' at ');
  const place = where >= 0 ? PLACE.exec(body.slice(where)) : null;
  return {
    class: unescapeJson(head[1]!),
    message: unescapeJson(place ? body.slice(0, where) : body),
    file: place?.[1] ?? null,
    line: place ? Number(place[2]) : null,
    frames: lines.slice(1).flatMap((line) => stackFrame(line) ?? []),
  };
}

export const laravel: LineParser = {
  multiline: true,
  line(line, ctx) {
    if (line.startsWith('{')) {
      const record = monologLine(line, ctx);
      if (record) return record;
    }
    const found = HEADER.exec(line);
    if (!found) return { more: line };
    const [, time, , level, rest] = found;
    const { message, context } = splitContext(rest!);
    return entry(numericTime(time!, 0, ctx) ?? readTime(ctx), levelByName(level!), message, {
      detail: context,
    });
  },
  finish(done) {
    if (done.exception || done.detail === null) return done;
    const exception = contextException(done.detail);
    return exception ? { ...done, exception } : done;
  },
};
