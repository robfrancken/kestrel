import {
  suiteError,
  TimelineEventSchema,
  type TimelineActor,
  type TimelineEvent,
  type TimelineFilter,
  type TimelinePage,
} from '@suite/contracts';

import type { MockState } from './state';

// The Project timeline in the mock (suite principles §6): the twin of the core's timeline/service.ts and export.ts.
// Events of a removed Project stay out of sight (its id is never reused) and are dropped when the slice is written.

export type TimelineInput = Omit<TimelineEvent, 'id' | 'at' | 'actor'> & {
  at?: string;
  actor?: TimelineActor;
};

/** INVALID_INPUT naming the first issue's path (or `what`), never its value; as the core's. */
export function invalidInput(
  what: string,
  error: { issues: { path: PropertyKey[]; message: string }[] },
): Error {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? what : issue.path.map(String).join('.');
  return suiteError('INVALID_INPUT', `${where}: ${issue?.message ?? 'invalid'}`);
}

const requireProject = (mock: MockState, projectId: string): void => {
  if (!mock.projectRecords.has(projectId)) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
};

const matches = (event: TimelineEvent, filter: TimelineFilter): boolean =>
  (filter.environmentKey === undefined || event.environmentKey === filter.environmentKey) &&
  (filter.applet === undefined || event.applet === filter.applet) &&
  (filter.actor === undefined || event.actor.kind === filter.actor) &&
  (filter.kind === undefined || event.kind === filter.kind);

/** The Project's matching rows, newest first. */
const rowsOf = (mock: MockState, projectId: string, filter: TimelineFilter) =>
  mock.timeline.filter((row) => row.event.projectId === projectId && matches(row.event, filter)).reverse();

const toBase64url = (text: string): string =>
  btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function decodeCursor(cursor: string): number {
  let text = '';
  try {
    if (/^[A-Za-z0-9_-]+$/.test(cursor)) text = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    text = '';
  }
  if (!/^[1-9]\d{0,15}$/.test(text)) throw suiteError('INVALID_INPUT', 'The timeline cursor is malformed');
  return Number(text);
}

/** timeline.retention for one Project: older than `days`, or beyond the newest `maxEntries`, go. */
function prune(mock: MockState, projectId: string): void {
  const { days, maxEntries } = mock.settings['timeline.retention'];
  const cutoff = new Date(mock.now().getTime() - days * 86_400_000).toISOString();
  const kept = new Set(
    mock.timeline
      .filter((row) => row.event.projectId === projectId && row.event.at >= cutoff)
      .slice(-maxEntries)
      .map((row) => row.seq),
  );
  mock.timeline = mock.timeline.filter((row) => row.event.projectId !== projectId || kept.has(row.seq));
}

/** Validates, stores, broadcasts timeline.appended and applies retention to the Project. */
export function appendTimeline(mock: MockState, input: TimelineInput): TimelineEvent {
  const ms = input.at === undefined ? mock.now().getTime() : Date.parse(input.at);
  if (Number.isNaN(ms)) throw suiteError('INVALID_INPUT', 'at: not a date and time');
  const parsed = TimelineEventSchema.safeParse({
    ...input,
    id: `tl_${mock.id()}`,
    at: new Date(ms).toISOString(),
    actor: input.actor ?? { kind: 'user' },
  });
  if (!parsed.success) throw invalidInput('the timeline event', parsed.error);
  const event = parsed.data;
  requireProject(mock, event.projectId);
  mock.timeline.push({ seq: ++mock.timelineSeq, event: structuredClone(event) });
  prune(mock, event.projectId);
  mock.persist('timeline');
  mock.events.broadcast('timeline.appended', { event });
  return event;
}

export function listTimeline(
  mock: MockState,
  projectId: string,
  filter: TimelineFilter,
  cursor: string | null,
  limit: number,
): TimelinePage {
  requireProject(mock, projectId);
  const before = cursor === null ? null : decodeCursor(cursor);
  const rows = rowsOf(mock, projectId, filter).filter((row) => before === null || row.seq < before);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    events: page.map((row) => structuredClone(row.event)),
    nextCursor: rows.length > limit && last ? toBase64url(String(last.seq)) : null,
  };
}

const HEADER = ['Time', 'Environment', 'Applet', 'Kind', 'Outcome', 'Rung', 'Actor', 'Summary'];
const cell = (value: string): string =>
  value
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n|\r/g, ' ');
const row = (cells: string[]): string => `| ${cells.map(cell).join(' | ')} |`;

/** The core's Markdown export: one table. */
function markdown(events: TimelineEvent[]): string {
  const lines = events.map((e) =>
    row([
      e.at,
      e.environmentKey ?? '',
      e.applet,
      e.kind,
      e.outcome ?? '',
      e.rung === null ? '' : `${e.rung}${e.rungSource ? ` (${e.rungSource})` : ''}`,
      e.actor.kind === 'agent' ? `agent: ${e.actor.name}` : 'user',
      e.summary,
    ]),
  );
  return `${[row(HEADER), `|${' --- |'.repeat(HEADER.length)}`, ...lines].join('\n')}\n`;
}

/** Writes into the mock's pretend file system. */
export function exportTimeline(
  mock: MockState,
  projectId: string,
  format: 'markdown' | 'json',
  filePath: string,
  filter: TimelineFilter,
): { count: number } {
  requireProject(mock, projectId);
  const events = rowsOf(mock, projectId, filter).map((r) => r.event);
  mock.files.set(filePath, format === 'json' ? `${JSON.stringify(events, null, 2)}\n` : markdown(events));
  return { count: events.length };
}
