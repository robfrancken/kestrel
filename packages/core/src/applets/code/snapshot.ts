import { CODE_SNAPSHOT_LIMITS, type CodeRunEvent, type CodeValueNode } from '@suite/contracts';

import { cutUtf8, utf8Bytes } from './text';

// Query-lens design §6.1 "Recording": a run's snapshot, recorded while it streams, is at most
// CODE_SNAPSHOT_LIMITS.bytes of JSON in the events' original order. Statuses, the exception, the writes and the result
// are always kept (a result that breaks the budget becomes a `truncated` node, then the exception is shortened); then,
// in that order of priority, queries (SQL cut at 4 KB), dumps (256 KB in all) and output (64 KB in all). Each kind is
// bounded while the run streams, so a long run holds little more than its snapshot. The query counts cover every query.

export interface SnapshotQueries {
  count: number;
  totalMs: number;
  /** The loader stopped reporting queries (status 'truncated', detail 'queries'). */
  truncated: boolean;
}

export interface Snapshot {
  events: CodeRunEvent[];
  /** Something was cut or left out. */
  truncated: boolean;
  queries: SnapshotQueries;
}

export interface SnapshotRecorder {
  push(event: CodeRunEvent): void;
  finish(): Snapshot;
}

interface Entry {
  index: number;
  event: CodeRunEvent;
  /** Its JSON and a comma. */
  bytes: number;
}

interface Bucket {
  entries: Entry[];
  bytes: number;
  cap: number;
  full: boolean;
}

/** `{"events":[],"snapshotTruncated":false}`, with room to spare. */
const ENVELOPE_BYTES = 64;
const BUDGET = CODE_SNAPSHOT_LIMITS.bytes - ENVELOPE_BYTES;
/** What a shortened exception keeps of each message and of its query's SQL. */
const SHORT_BYTES = CODE_SNAPSHOT_LIMITS.querySqlBytes;

const cost = (event: CodeRunEvent): number => utf8Bytes(JSON.stringify(event)) + 1;

const truncatedNode = (node: CodeValueNode): CodeValueNode => ({
  type: 'truncated',
  reason: 'size',
  class: 'class' in node ? node.class : null,
});

/** The output event cut to cost at most `room`, or null when nothing of it fits. */
function cutOutput(event: Extract<CodeRunEvent, { type: 'output' }>, room: number): CodeRunEvent | null {
  let text = cutUtf8(event.text, room);
  // JSON escapes can make the event longer than its text: cut again by the excess until it fits.
  for (;;) {
    if (text === '') return null;
    const over = cost({ ...event, text }) - room;
    if (over <= 0) return { ...event, text };
    text = cutUtf8(text, utf8Bytes(text) - over);
  }
}

function shortException(event: Extract<CodeRunEvent, { type: 'exception' }>): CodeRunEvent {
  return {
    ...event,
    message: cutUtf8(event.message, SHORT_BYTES),
    previous: event.previous.map((previous) => ({
      ...previous,
      message: cutUtf8(previous.message, SHORT_BYTES),
    })),
    ...(event.query
      ? { query: { ...event.query, sql: cutUtf8(event.query.sql, SHORT_BYTES), bindings: [], altered: true } }
      : {}),
  };
}

export function createSnapshotRecorder(): SnapshotRecorder {
  let index = 0;
  let truncated = false;
  const queries: SnapshotQueries = { count: 0, totalMs: 0, truncated: false };
  const kept: Array<{ index: number; event: CodeRunEvent }> = [];
  const bucket = (cap: number): Bucket => ({ entries: [], bytes: 0, cap, full: false });
  // Queries are bounded only by the whole budget; what fits is decided at the finish.
  const low = {
    queries: bucket(BUDGET),
    dumps: bucket(CODE_SNAPSHOT_LIMITS.dumpBytes),
    output: bucket(CODE_SNAPSHOT_LIMITS.outputBytes),
  };

  const add = (into: Bucket, event: CodeRunEvent, at: number): void => {
    if (into.full) {
      truncated = true;
      return;
    }
    let entry: Entry | null = { index: at, event, bytes: cost(event) };
    if (into.bytes + entry.bytes > into.cap) {
      into.full = true;
      truncated = true;
      const cut = event.type === 'output' ? cutOutput(event, into.cap - into.bytes) : null;
      entry = cut && { index: at, event: cut, bytes: cost(cut) };
    }
    if (!entry) return;
    into.entries.push(entry);
    into.bytes += entry.bytes;
  };

  return {
    push(event) {
      const at = index++;
      switch (event.type) {
        case 'query': {
          queries.count++;
          queries.totalMs += event.timeMs;
          const sql = cutUtf8(event.sql, CODE_SNAPSHOT_LIMITS.querySqlBytes);
          if (sql !== event.sql) truncated = true;
          add(low.queries, sql === event.sql ? event : { ...event, sql }, at);
          return;
        }
        case 'dump':
          add(low.dumps, event, at);
          return;
        case 'output':
          add(low.output, event, at);
          return;
        case 'status':
          if (event.code === 'truncated' && event.detail === 'queries') queries.truncated = true;
          kept.push({ index: at, event });
          return;
        default:
          kept.push({ index: at, event });
      }
    },

    finish() {
      let entries: Entry[] = kept.map(({ index: at, event }) => ({ index: at, event, bytes: cost(event) }));
      const total = (): number => entries.reduce((sum, entry) => sum + entry.bytes, 0);
      /** While the kept events break the budget, swaps in the smaller events `change` gives. */
      const shrink = (change: (event: CodeRunEvent) => CodeRunEvent | null): void => {
        if (total() <= BUDGET) return;
        entries = entries.map((entry) => {
          const smaller = change(entry.event);
          if (!smaller) return entry;
          truncated = true;
          return { ...entry, event: smaller, bytes: cost(smaller) };
        });
      };
      shrink((event) => (event.type === 'result' ? { ...event, node: truncatedNode(event.node) } : null));
      shrink((event) => (event.type === 'exception' ? shortException(event) : null));

      let room = BUDGET - total();
      for (const into of [low.queries, low.dumps, low.output])
        for (const entry of into.entries) {
          if (entry.bytes <= room) {
            entries.push(entry);
            room -= entry.bytes;
            continue;
          }
          truncated = true;
          const cut = entry.event.type === 'output' ? cutOutput(entry.event, room) : null;
          if (cut) {
            entries.push({ index: entry.index, event: cut, bytes: cost(cut) });
            room -= cost(cut);
          }
          break;
        }

      return {
        events: entries.sort((a, b) => a.index - b.index).map((entry) => entry.event),
        truncated,
        queries: { ...queries },
      };
    },
  };
}
