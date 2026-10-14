import type { TimelineEvent } from '@suite/contracts';

// timeline.export's formats (suite principles §6): JSON is the array of events; Markdown is one table.

const HEADER = ['Time', 'Environment', 'Applet', 'Kind', 'Outcome', 'Rung', 'Actor', 'Summary'];

/** A table cell: pipes escaped and line breaks flattened, so a value can't break the table. */
const cell = (value: string): string =>
  value
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n|\r/g, ' ');

const row = (cells: string[]): string => `| ${cells.map(cell).join(' | ')} |`;

function columns(event: TimelineEvent): string[] {
  const rung = event.rung === null ? '' : `${event.rung}${event.rungSource ? ` (${event.rungSource})` : ''}`;
  const actor = event.actor.kind === 'agent' ? `agent: ${event.actor.name}` : 'user';
  return [
    event.at,
    event.environmentKey ?? '',
    event.applet,
    event.kind,
    event.outcome ?? '',
    rung,
    actor,
    event.summary,
  ];
}

export function timelineJson(events: TimelineEvent[]): string {
  return `${JSON.stringify(events, null, 2)}\n`;
}

export function timelineMarkdown(events: TimelineEvent[]): string {
  const lines = [row(HEADER), `|${' --- |'.repeat(HEADER.length)}`, ...events.map((e) => row(columns(e)))];
  return `${lines.join('\n')}\n`;
}
