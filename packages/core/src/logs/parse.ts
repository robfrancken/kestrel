import type { MonitorLogKind } from '@suite/contracts';

import { auth } from './parsers/auth';
import { generic, genericEntry, isMore, type LineParser, type LineRead } from './parsers/common';
import { mysql, postgresql, redis } from './parsers/databases';
import { docker } from './parsers/docker';
import { journal } from './parsers/journal';
import { laravel } from './parsers/laravel';
import { nginxAccess, nginxError } from './parsers/nginx';
import { phpFpm } from './parsers/php-fpm';
import { supervisor, worker } from './parsers/processes';
import type { ParseContext, ParsedEntry, ParserCarry } from './types';

// Monitor applet design §4.5: a chunk of a source's text, as whole lines, into entries. A multi-line kind's last entry
// stays open in the carry until the next entry starts, or until an empty text ends it (the log was quiet for a cycle).
// An entry keeps at most 200 lines and 64 KiB of detail: twice what is stored, so the redactor sees past the cut and a
// secret that starts in the stored part is replaced whole. The carry handed in is never changed.

const PARSERS: Readonly<Record<Exclude<MonitorLogKind, 'docker'>, LineParser>> = {
  nginxAccess,
  nginxError,
  phpFpm,
  laravel,
  mysql,
  postgresql,
  redis,
  journal,
  auth,
  supervisor,
  worker,
  generic,
};

export const ENTRY_LINES_MAX = 200;
export const DETAIL_KEPT_MAX = 64 * 1024;

const parserFor = (kind: MonitorLogKind, ctx: ParseContext): LineParser =>
  kind === 'docker' ? docker(ctx) : PARSERS[kind];

interface Open {
  entry: ParsedEntry;
  lines: number;
}

function append(open: Open, more: string): void {
  if (open.lines >= ENTRY_LINES_MAX) return;
  const detail = open.entry.detail === null ? more : `${open.entry.detail}\n${more}`;
  const cut = detail.length > DETAIL_KEPT_MAX;
  open.entry.detail = cut ? detail.slice(0, DETAIL_KEPT_MAX) : detail;
  open.lines = cut ? ENTRY_LINES_MAX : open.lines + 1;
}

/** The text's lines, without a trailing empty one or a line's carriage return. */
function linesOf(text: string): string[] {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

/**
 * A line as its parser reads it, or as a generic line when the parser throws: a hostile line (JSON nested deeper than
 * the stack) never stops a source's chunk.
 */
function readSafely(parser: LineParser, line: string, ctx: ParseContext): LineRead {
  try {
    return parser.line(line, ctx);
  } catch {
    return genericEntry(line, ctx);
  }
}

/** A complete entry as its parser finishes it, or as it is when that throws. */
function finishSafely(parser: LineParser, entry: ParsedEntry): ParsedEntry {
  try {
    return parser.finish ? parser.finish(entry) : entry;
  } catch {
    return entry;
  }
}

export function parse(
  kind: MonitorLogKind,
  text: string,
  carry: ParserCarry | null,
  ctx: ParseContext,
): { entries: ParsedEntry[]; carry: ParserCarry | null } {
  const parser = parserFor(kind, ctx);
  const entries: ParsedEntry[] = [];
  const done = (by: LineParser, finished: ParsedEntry): void => {
    entries.push(finishSafely(by, finished));
  };
  let open: Open | null = null;
  if (carry !== null) {
    // A carry from another kind (a source whose kind changed) ends where it is.
    if (carry.kind === kind) open = { entry: { ...carry.entry }, lines: carry.lines };
    else done(parserFor(carry.kind, ctx), carry.entry);
  }
  for (const line of linesOf(text)) {
    const read = readSafely(parser, line, ctx);
    if (isMore(read)) {
      if (open) append(open, read.more);
      else entries.push(genericEntry(read.more, ctx));
      continue;
    }
    if (open) done(parser, open.entry);
    open = { entry: read, lines: 1 };
  }
  if (open && (text === '' || !parser.multiline)) {
    done(parser, open.entry);
    open = null;
  }
  return { entries, carry: open ? { kind, entry: open.entry, lines: open.lines } : null };
}
