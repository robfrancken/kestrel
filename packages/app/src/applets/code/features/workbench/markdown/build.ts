import {
  CODE_MARKDOWN_MAX_BYTES,
  type CodeRunRecord,
  type CodeValueNode,
  type CodeWrite,
} from '@suite/contracts';

import { formatDuration, formatMs } from '../composables/format';
import { summaryText } from '../composables/lens';
import { childrenOf, hiddenCount, summarize } from '../composables/values';
import { analyse, type LensQuery } from '#app/shared/lens';
import { foldEvents, type ExceptionEvent } from '../stores/runs';
import { fence, inlineText, tableCell } from './escape';

// Query-lens design §6.3: a stored run as a Markdown document, built in the renderer so its words come from the locale
// file: a title, a line of facts, the code, the result as an indented tree, the lens summary and a query table, the
// writes, then dumps, output and the exception with vendor frames folded. Every piece of the run's own text goes
// through escape.ts. The document is capped at CODE_MARKDOWN_MAX_BYTES: sections that don't fit are left out, with a
// note.

type Translate = (key: string, params?: Record<string, unknown>, plural?: number) => string;

export interface MarkdownContext {
  scratchpadName: string;
  /** The run's Project, when the window knows its name. */
  projectName?: string | null;
  slowMs: number;
  t: Translate;
}

const encoder = new TextEncoder();
const bytes = (text: string): number => encoder.encode(text).length;

/** `2026-10-19T14:03:05.120Z` → `2026-10-19 14:03:05 UTC`: the same on every machine. */
export const runTime = (iso: string): string => iso.replace('T', ' ').replace(/(\.\d+)?Z$/, ' UTC');

/** The value as indented lines, one node per line: `key: summary`. Lists the encoder cut say how many are missing. */
export function valueTree(node: CodeValueNode, t: Translate): string {
  const lines: string[] = [];
  const walk = (current: CodeValueNode, label: string, depth: number): void => {
    lines.push(`${'  '.repeat(depth)}${label}${summarize(current, t)}`);
    for (const child of childrenOf(current) ?? []) {
      const note = child.note === null ? '' : ` (${t(`code.value.note.${child.note}`)})`;
      walk(child.node, `${child.key}${note}: `, depth + 1);
    }
    const missing = hiddenCount(current);
    if (missing > 0) lines.push(`${'  '.repeat(depth + 1)}${t('code.value.cut', { count: missing })}`);
  };
  walk(node, '', 0);
  return lines.join('\n');
}

function badges(query: LensQuery, shapeCount: number, t: Translate): string {
  const parts: string[] = [];
  if (query.slow) parts.push(t('code.lens.badge.slow'));
  if (query.groupId !== null) parts.push(t('code.lens.badge.n1'));
  else if (query.duplicateOf !== null)
    parts.push(
      t(query.exact ? 'code.lens.badge.duplicateExact' : 'code.lens.badge.duplicate', { k: shapeCount }),
    );
  if (query.write) {
    const rows =
      query.write.rows === null
        ? t('code.writes.rowsUnknown')
        : t('code.writes.rows', { n: query.write.rows }, query.write.rows);
    parts.push(t('code.lens.badge.write', { operation: query.write.operation, rows }));
  }
  return parts.join(', ');
}

function queriesSection(record: CodeRunRecord, ctx: MarkdownContext): string | null {
  const { t } = ctx;
  const lens = analyse(record.events, { slowMs: ctx.slowMs });
  if (lens.queries.length === 0) return null;
  const counts = new Map<string, number>();
  for (const query of lens.queries) counts.set(query.key, (counts.get(query.key) ?? 0) + 1);
  const header = ['index', 'sql', 'time', 'badges', 'origin', 'values'].map((column) =>
    t(`code.markdown.column.${column}`),
  );
  const rows = lens.queries.map((query) => {
    const { event } = query;
    const origin = event.origin ? `${event.origin.file}:${event.origin.line}` : '';
    return [
      String(query.index + 1),
      event.sql,
      formatMs(event.timeMs),
      badges(query, counts.get(query.key) ?? 1, t),
      origin,
      event.bindings.length > 0 ? JSON.stringify(event.bindings) : '',
    ]
      .map((cell) => tableCell(cell))
      .join(' | ');
  });
  return [
    `## ${t('code.markdown.queries')}`,
    '',
    inlineText(summaryText(lens, t)),
    '',
    `| ${header.join(' | ')} |`,
    `|${header.map(() => ' --- ').join('|')}|`,
    ...rows.map((row) => `| ${row} |`),
  ].join('\n');
}

function writeLine(write: CodeWrite, dry: boolean, t: Translate): string {
  const rows =
    write.rows === null ? t('code.writes.someRows') : t('code.writes.rows', { n: write.rows }, write.rows);
  const what = t(`code.writes.op.${write.operation}.${dry ? 'dry' : 'done'}`, {
    rows,
    table: write.table ?? t('code.writes.unknownTable'),
  });
  const where = t('code.markdown.writeWhere', {
    connection: write.connection,
    statements: t('code.writes.statements', { n: write.statements }, write.statements),
  });
  return `- ${inlineText(what)} (${inlineText(where)})`;
}

function exceptionSection(exception: ExceptionEvent, t: Translate): string {
  const place = (file: string | null, line: number | null): string =>
    file === null ? t('code.exception.unknownPlace') : line === null ? file : `${file}:${line}`;
  const trace: string[] = [];
  let vendor = 0;
  const flush = (): void => {
    if (vendor > 0) trace.push(t('code.exception.vendorFrames', { count: vendor }, vendor));
    vendor = 0;
  };
  for (const frame of exception.trace) {
    if (frame.vendor) {
      vendor++;
      continue;
    }
    flush();
    trace.push(`${frame.call} ${place(frame.file, frame.line)}`);
  }
  flush();
  const previous = exception.previous.map(
    (cause) =>
      `${t('code.exception.previous')}: ${cause.class}: ${cause.message} (${place(cause.file, cause.line)})`,
  );
  return [
    `## ${t('code.markdown.exception')}`,
    '',
    fence(`${exception.class}: ${exception.message}\n${place(exception.file, exception.line)}`, 'text'),
    ...(trace.length > 0 ? ['', fence([...trace, ...previous].join('\n'), 'text')] : []),
  ].join('\n');
}

/** The facts line: Project · environment · target · level · outcome · duration · PHP. */
function factsLine(record: CodeRunRecord, ctx: MarkdownContext): string {
  const { t } = ctx;
  const level = record.level === 'apply' ? t('code.level.apply') : t(`code.level.${record.level}`);
  return [
    ...(ctx.projectName ? [ctx.projectName] : []),
    ...(record.environment ? [record.environment.name] : []),
    record.target,
    level,
    t(`code.outcome.${record.outcome}`),
    formatDuration(record.durationMs),
    ...(record.php === null ? [] : [t('code.status.php', { version: record.php })]),
  ]
    .map((part) => inlineText(part))
    .join(` ${t('code.status.separator')} `);
}

export function runMarkdown(
  record: CodeRunRecord,
  ctx: MarkdownContext,
): { markdown: string; truncated: boolean } {
  const { t } = ctx;
  const { result, dumps, output: chunks, exception } = foldEvents(record.events);
  const output = chunks.map((chunk) => chunk.text).join('');
  const writes = record.writes ?? [];

  const head = [
    `# ${inlineText(t('code.markdown.title', { name: ctx.scratchpadName, time: runTime(record.startedAt) }))}`,
    '',
    factsLine(record, ctx),
    ...(record.valuesKept ? [] : ['', inlineText(t('code.markdown.valuesNotKept'))]),
    ...(record.snapshotTruncated ? ['', inlineText(t('code.markdown.snapshotCut'))] : []),
    '',
    `## ${t('code.markdown.code')}`,
    '',
    fence(record.code, 'php'),
  ].join('\n');
  const sections = [
    result ? `## ${t('code.markdown.result')}\n\n${fence(valueTree(result, t), 'text')}` : null,
    queriesSection(record, ctx),
    writes.length > 0
      ? [
          `## ${t('code.markdown.writes')}`,
          '',
          ...writes.map((w) => writeLine(w, record.level === 'dryRun', t)),
        ].join('\n')
      : null,
    dumps.length > 0
      ? [
          `## ${t('code.markdown.dumps')}`,
          ...dumps.flatMap((node, index) => [
            '',
            `### ${t('code.dumps.item', { n: index + 1 })}`,
            '',
            fence(valueTree(node, t), 'text'),
          ]),
        ].join('\n')
      : null,
    output !== '' ? `## ${t('code.markdown.output')}\n\n${fence(output, 'text')}` : null,
    exception ? exceptionSection(exception, t) : null,
  ].filter((section): section is string => section !== null);

  const note = `\n\n${inlineText(t('code.markdown.cut'))}\n`;
  const budget = CODE_MARKDOWN_MAX_BYTES - bytes(note);
  let markdown = head;
  let size = bytes(head);
  for (const section of sections) {
    const next = bytes(section) + 2;
    if (size + next > budget) return { markdown: `${markdown}${note}`, truncated: true };
    markdown += `\n\n${section}`;
    size += next;
  }
  return { markdown: `${markdown}\n`, truncated: false };
}

/** `users-2026-10-19-140305.md`: the scratchpad's name without what file systems refuse, and the run's time. */
export function markdownFileName(scratchpadName: string, startedAt: string): string {
  // Control characters and what Windows, macOS and Linux refuse in a file name.
  // eslint-disable-next-line no-control-regex
  const name = scratchpadName.replace(/[\u0000-\u001f\u007f/\\:*?"<>|]+/g, '-').trim() || 'run';
  const time = startedAt.slice(0, 19).replace('T', '-').replace(/:/g, '');
  return `${name}-${time}.md`;
}
