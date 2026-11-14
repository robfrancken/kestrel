import {
  SITE_LOG_LINE_BYTES,
  SITE_LOG_PAGE_BYTES,
  suiteError,
  type SiteLogLine,
  type SiteLogPage,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { APP_LOG } from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { APP_LOG_LINES, BRANCH_RUN_LOG, IMAGE_RUN_LOG } from './fixtures';
import {
  folderOf,
  isTask,
  processesOf,
  processId,
  siteRecord,
  sitesError,
  sitesOf,
  type LogBuffer,
} from './store';

// Process logs in the mock (local sites design §5.2): lines in memory with the byte offsets the core's files would
// give them. Past MAX_LINES the older half is dropped, as a rotation would: offsets renumber from 0 and the windows
// that follow get `reset`.

const MAX_LINES = 4000;
const encoder = new TextEncoder();
const bytes = (text: string): number => encoder.encode(text).length + 1; // the newline

function bufferOf(mock: MockState, siteId: string, key: string): LogBuffer {
  const logs = sitesOf(mock).logs;
  const id = processId(siteId, key);
  let buffer = logs.get(id);
  if (!buffer) {
    buffer = { lines: [], end: 0, rotated: false, resets: new Set() };
    logs.set(id, buffer);
  }
  return buffer;
}

/**
 * NOT_FOUND unless the site has that process, it is a branch site's run log, a fix task that ran, or a Laravel site's
 * app log (§10.4), which starts with the lines its storage/logs/laravel.log holds.
 */
export function checkProcess(mock: MockState, siteId: string, key: string): void {
  const record = siteRecord(mock, siteId);
  if (key === BRANCH_RUN_LOG && record.branch !== null) return;
  if (key === IMAGE_RUN_LOG && record.image) return;
  if (isTask(key) && sitesOf(mock).runtime.get(siteId)?.has(key)) return;
  if (key === APP_LOG && folderOf(mock, record)?.kind === 'laravel') {
    const buffer = bufferOf(mock, siteId, key);
    if (buffer.end === 0) appendLog(mock, siteId, key, APP_LOG_LINES);
    return;
  }
  if (!processesOf(mock, record).some((process) => process.key === key))
    throw suiteError('NOT_FOUND', `Site ${record.name} has no process ${key}`);
}

function send(mock: MockState, siteId: string, key: string, lines: SiteLogLine[], buffer: LogBuffer): void {
  for (const origin of sitesOf(mock).follows.get(processId(siteId, key))?.values() ?? []) {
    const reset = buffer.resets.delete(origin.id);
    mock.events.toOrigin(origin, 'sites.log', { siteId, process: key, lines, end: buffer.end, reset });
  }
}

/** Drops the older half and renumbers, as a rotation would; every follower's next event says reset. */
function rotate(mock: MockState, siteId: string, key: string, buffer: LogBuffer): void {
  const kept = buffer.lines.slice(buffer.lines.length / 2);
  const shift = kept[0]?.offset ?? buffer.end;
  buffer.lines = kept.map((line) => ({ offset: line.offset - shift, text: line.text }));
  buffer.end -= shift;
  buffer.rotated = true;
  for (const originId of sitesOf(mock).follows.get(processId(siteId, key))?.keys() ?? [])
    buffer.resets.add(originId);
}

/** Appends lines as the process would write them, and sends them to the windows following it. */
export function appendLog(mock: MockState, siteId: string, key: string, texts: readonly string[]): void {
  const buffer = bufferOf(mock, siteId, key);
  const added: SiteLogLine[] = [];
  for (const raw of texts) {
    const text = raw.length > SITE_LOG_LINE_BYTES ? raw.slice(0, SITE_LOG_LINE_BYTES) : raw;
    const line = { offset: buffer.end, text };
    buffer.end += bytes(text);
    buffer.lines.push(line);
    added.push(line);
  }
  if (buffer.lines.length > MAX_LINES) {
    rotate(mock, siteId, key, buffer);
    send(mock, siteId, key, buffer.lines.slice(-added.length), buffer);
  } else send(mock, siteId, key, added, buffer);
}

/** The last lines of a process's log, for a crashed process's view. */
export function lastLines(mock: MockState, siteId: string, key: string, count: number): string[] {
  return bufferOf(mock, siteId, key)
    .lines.slice(-count)
    .map((line) => line.text);
}

/** sites.logs.read: pages backwards from `before`, at most `limit` lines and 1 MB. */
export function readLog(
  mock: MockState,
  siteId: string,
  key: string,
  before: number | undefined,
  limit: number,
): SiteLogPage {
  checkProcess(mock, siteId, key);
  const buffer = bufferOf(mock, siteId, key);
  const earlier = buffer.lines.filter((line) => before === undefined || line.offset < before);
  const lines: SiteLogLine[] = [];
  let size = 0;
  for (let i = earlier.length - 1; i >= 0 && lines.length < limit; i -= 1) {
    const line = earlier[i]!;
    size += bytes(line.text);
    if (size > SITE_LOG_PAGE_BYTES) break;
    lines.unshift(line);
  }
  const first = lines[0];
  const last = lines.at(-1);
  const end = last ? last.offset + bytes(last.text) : Math.min(before ?? buffer.end, buffer.end);
  return { lines, start: first?.offset ?? end, end, rotated: buffer.rotated };
}

export function followLog(mock: MockState, siteId: string, key: string, origin: OriginPort): { end: number } {
  checkProcess(mock, siteId, key);
  const id = processId(siteId, key);
  const follows = sitesOf(mock).follows;
  const followers = follows.get(id) ?? new Map<string, OriginPort>();
  followers.set(origin.id, origin);
  follows.set(id, followers);
  return { end: bufferOf(mock, siteId, key).end };
}

export function unfollowLog(mock: MockState, siteId: string, key: string, origin: OriginPort): void {
  checkProcess(mock, siteId, key);
  sitesOf(mock).follows.get(processId(siteId, key))?.delete(origin.id);
}

/** sites.logs.clear: empties the log (both files, in the core); followers get an empty `reset` event. */
export function clearLog(mock: MockState, siteId: string, key: string): void {
  checkProcess(mock, siteId, key);
  if (key === APP_LOG)
    throw sitesError(
      'INVALID_INPUT',
      'The Laravel log is read-only here',
      'readOnlyLog',
      'Clear it in the project.',
    );
  const buffer = bufferOf(mock, siteId, key);
  buffer.lines = [];
  buffer.end = 0;
  buffer.rotated = false;
  for (const originId of sitesOf(mock).follows.get(processId(siteId, key))?.keys() ?? [])
    buffer.resets.add(originId);
  send(mock, siteId, key, [], buffer);
}
