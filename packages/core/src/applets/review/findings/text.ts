import {
  FINDING_ISSUE_TITLE_MAX,
  type CapturedRequest,
  type ReviewFinding,
  type ReviewFindingSummary,
} from '@suite/contracts';

import { inline, quiet, shortSha, testerLine, unreferenced } from '../markdown';
import { counted, cut } from '../text';

// WP 14.14a (the review of #390): what a finding posts, as a comment or an issue. Counts only, and the tester's words:
// never a URL, a request path, SQL, a log line, a body or a row value, which stay on the tester's machine (RV6). The
// title, the step and the description are made inert with markdown.ts (no mention, image, link, reference or GitLab
// quick action); the description keeps its lines, each quoted and written as a step's note is (testerLine, hunt 6
// design call 13), its backslashes escaped first so none undoes an escape of quiet's (`\[x\](//evil.example)`,
// security review of #393). An issue's own title mentions and references no one
// (GitLab reads `@ana`, `#12` and `group/proj#3` in a title as real ones), and its backslashes stay as typed.

/** The title an issue is filed with: no mention, reference or commit SHA, within the issue title limit. */
export const findingIssueTitle = (title: string): string => cut(unreferenced(title), FINDING_ISSUE_TITLE_MAX);

/** The marker a finding's comment or issue starts with. */
export const findingMarker = (findingId: string): string =>
  `<!-- suite:review-finding v1 finding=${findingId} -->`;

const sum = (requests: readonly CapturedRequest[], pick: (request: CapturedRequest) => number): number =>
  requests.reduce((total, request) => total + pick(request), 0);

/** What a finding holds, counted: the list's summary and the posted text say the same. */
export function findingCounts(
  finding: Pick<ReviewFinding, 'requests' | 'diff'>,
): ReviewFindingSummary['counts'] {
  const tables = finding.diff?.tables ?? [];
  return {
    requests: finding.requests.length,
    queries: sum(finding.requests, (r) => r.queries.length),
    exceptions: sum(finding.requests, (r) => r.exceptions.length),
    logs: sum(finding.requests, (r) => r.logs.length),
    mail: sum(finding.requests, (r) => r.mail.length),
    jobs: sum(finding.requests, (r) => r.jobs.length),
    tables: tables.length,
    rows: tables.reduce((n, t) => n + t.inserted.length + t.updated.length + t.deleted.length, 0),
  };
}

const many = (count: number, one: string, more: string): string => `${count} ${count === 1 ? one : more}`;

export interface FindingTextInput {
  finding: ReviewFinding;
  /** The step's title as the session has it. */
  step: string;
  /** The review window's capture of the step, while it is kept. */
  capture: { errors: number; failed: number } | null;
}

export function findingText({ finding, step, capture }: FindingTextInput): string {
  const counts = findingCounts(finding);
  const left = [
    finding.requestsOmitted > 0 ? `${finding.requestsOmitted} left out` : null,
    finding.requestsInvalid > 0 ? `${finding.requestsInvalid} unreadable` : null,
  ].filter((part) => part !== null);
  const records =
    counts.requests + left.length === 0
      ? null
      : `${counted(counts.requests, 'request')} the site recorded: ${many(counts.queries, 'query', 'queries')}, ` +
        `${counted(counts.exceptions, 'exception')}, ${counted(counts.logs, 'log line')}, ` +
        `${many(counts.mail, 'mail', 'mails')}, ${counted(counts.jobs, 'job')}` +
        (left.length > 0 ? ` (${left.join(', ')})` : '');
  const database =
    finding.diffState === 'ready'
      ? `database: ${counted(counts.tables, 'table')} changed, ${counted(counts.rows, 'row')}` +
        ((finding.diff?.omittedTables ?? 0) > 0
          ? ` (${counted(finding.diff!.omittedTables, 'table')} left out)`
          : '')
      : finding.diffState === 'failed'
        ? 'database: its changes couldn’t be read'
        : null;
  const evidence = [
    finding.evidenceId === null ? null : 'a screenshot',
    capture === null
      ? null
      : `the review window’s console and network: ${counted(capture.errors, 'error')}, ` +
        `${counted(capture.failed, 'failed request')}`,
    records,
    database,
  ].filter((part) => part !== null);
  const description = finding.description.trim();
  return [
    findingMarker(finding.id),
    `**Finding** · ${quiet(inline(step))} · tested at \`${shortSha(finding.sha)}\``,
    `**${testerLine(finding.title)}**`,
    description === ''
      ? null
      : description
          .split(/\r?\n/)
          .map((line) => `> ${testerLine(line)}`.trimEnd())
          .join('\n'),
    evidence.length === 0
      ? null
      : `**Evidence**, kept on the tester’s machine:\n${evidence.map((part) => `- ${part}`).join('\n')}`,
  ]
    .filter((part) => part !== null)
    .join('\n\n');
}
