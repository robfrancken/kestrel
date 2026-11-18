import type {
  CapturedRequest,
  CellValue,
  FindingTracking,
  ReviewFindingSummary,
  RowsDiffTable,
} from '@suite/contracts';

// Findings in words and text (capture and snapshot design §8.3, §14; WP 14.14b): a finding's counts as its list shows
// them, the tracking line, and a finding's records and step diff as plain text. Everything in a record came from the
// site, redacted by capture, and every value in a diff from its database: it is only ever shown as text, never as a
// link or HTML.

type T = (key: string, params?: Record<string, unknown>, plural?: number) => string;

/** "2 requests · 3 queries · 1 exception · 2 tables (3 rows)"; the parts that are zero are left out. */
export function countsLine(counts: ReviewFindingSummary['counts'], t: T): string {
  const part = (key: keyof ReviewFindingSummary['counts']) =>
    counts[key] > 0 ? t(`review.finding.count.${key}`, { n: counts[key] }, counts[key]) : null;
  const tables =
    counts.tables > 0
      ? t('review.finding.count.tables', { n: counts.tables, rows: counts.rows }, counts.tables)
      : null;
  return [
    part('requests'),
    part('queries'),
    part('exceptions'),
    part('logs'),
    part('mail'),
    part('jobs'),
    tables,
  ]
    .filter((each) => each !== null)
    .join(' · ');
}

/** Track database changes in a line: the step's snapshot as it is, else what turning it on would read. */
export function trackingLine(tracking: FindingTracking, t: T, size: (bytes: number) => string): string {
  if (!tracking.available) return t('review.finding.tracking.unavailable');
  const step = tracking.on ? tracking.step : null;
  if (step?.state === 'snapshotting')
    return step.progress === null
      ? t('review.finding.tracking.snapshotting')
      : t('review.finding.tracking.progress', { percent: Math.round(step.progress * 100) });
  if (step?.state === 'failed') return t('review.finding.tracking.failed');
  if (step?.state === 'ready') return t('review.finding.tracking.ready');
  return tracking.estimateBytes === null
    ? t('review.finding.tracking.idle')
    : t('review.finding.tracking.estimate', { size: size(tracking.estimateBytes) });
}

const valueText = (value: CellValue): string => JSON.stringify(value) ?? 'null';
const rowText = (row: Record<string, CellValue>): string =>
  Object.entries(row)
    .map(([column, value]) => `${column}=${valueText(value)}`)
    .join(', ');

/** One table of a step diff, a line a row: + inserted, ~ updated (each changed column, from → to), − deleted. */
export function diffTableText(table: RowsDiffTable, t: T): string {
  if (table.keyless) return t('review.finding.diff.keyless', { n: table.omitted }, table.omitted);
  return [
    ...table.inserted.map((row) => `+ ${rowText(row)}`),
    ...table.updated.map(
      ({ key, changes }) =>
        `~ ${rowText(key)}: ${Object.entries(changes)
          .map(([column, { from, to }]) => `${column} ${valueText(from)} → ${valueText(to)}`)
          .join(', ')}`,
    ),
    ...table.deleted.map((row) => `− ${rowText(row)}`),
    ...(table.omitted > 0 ? [t('review.finding.diff.omitted', { n: table.omitted }, table.omitted)] : []),
  ].join('\n');
}

/** A recorded request's own lines: its route, queries, exceptions, log lines, mail and jobs, as text. */
export function requestText(request: CapturedRequest, t: T): string {
  const lines: string[] = [];
  if (request.route)
    lines.push(t('review.finding.request.route', { name: request.route.name ?? request.route.uri }));
  for (const query of request.queries) {
    const bindings =
      query.bindings.length > 0 ? ` [${query.bindings.map((b) => JSON.stringify(b)).join(', ')}]` : '';
    const at = query.origin ? ` (${query.origin.file}:${query.origin.line})` : '';
    lines.push(`${t('review.finding.request.query', { ms: query.timeMs })} ${query.sql}${bindings}${at}`);
  }
  for (const exception of request.exceptions)
    lines.push(
      `${t('review.finding.request.exception')} ${exception.class}: ${exception.message}${
        exception.file === null ? '' : ` (${exception.file}:${exception.line ?? '?'})`
      }`,
    );
  for (const log of request.logs) lines.push(`${log.level}: ${log.message}`);
  for (const mail of request.mail)
    lines.push(
      t('review.finding.request.mail', { subject: mail.subject ?? '', to: mail.to.join(', ') || '—' }),
    );
  for (const job of request.jobs)
    lines.push(
      t('review.finding.request.job', {
        job: job.job,
        queue: job.queue ?? t('review.finding.request.defaultQueue'),
      }),
    );
  return lines.join('\n');
}
