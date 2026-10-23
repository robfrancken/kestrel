import { brand } from '@suite/brand';
import {
  POSTED_BODY_MAX,
  stepCounts,
  SUMMARY_COMMENT_MARKER,
  VERDICT_POSTS,
  type Account,
  type ReviewSession,
  type ReviewStep,
  type ReviewSubmission,
  type StepCounts,
  type SubmitRecord,
  type Verdict,
} from '@suite/contracts';

import type { ReviewPostedText } from '#core/store/types';

// Review design §3.5: the Markdown a sign-off posts, which the finish dialog shows as text first. The review carries
// the verdict, the tally, the failing and blocked steps and the tester's summary; the check run and the summary comment
// carry the full table. Every part names the checklist's source and marks the tester's own steps (§3.3). Step titles
// and notes are escaped for tables and HTML; a mention in text that came from the repository never pings anyone (the
// tester's own words keep theirs); every body stays below GitHub's limit.

export const VERDICT_TEXT: Record<Verdict, string> = {
  approve: 'Approved',
  requestChanges: 'Changes requested',
  comment: 'Commented',
};

const RESULT_TEXT: Record<NonNullable<ReviewStep['result']>, string> = {
  pass: 'Passed',
  fail: 'Failed',
  blocked: 'Blocked',
  na: 'N/A',
};

/** How many earlier sign-offs the summary comment lists. */
const HISTORY_MAX = 5;

export const shortSha = (sha: string): string => sha.slice(0, 7);

/** One line for a table cell or a list item: backslashes and pipes escaped, line breaks as spaces, no HTML. */
const inline = (text: string): string =>
  text
    .replace(/[\\|]/g, (c) => `\\${c}`)
    .replace(/</g, '&lt;')
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .trim();

/** Text from the repository: a zero-width non-joiner after `@`, so a checklist never mentions anyone. */
const quiet = (text: string): string => text.replace(/@/g, '@‌');

/** The tester's summary: its lines and mentions kept, no HTML. */
const prose = (text: string): string => text.replace(/</g, '&lt;').trim();

const stepTitle = (step: ReviewStep): string =>
  step.addedByTester ? `${inline(step.title)} · *Added by the tester*` : quiet(inline(step.title));

/** "6 of 7 passed · 1 N/A": what was answered, and how many steps weren't. */
export function tally(counts: StepCounts): string {
  const open = counts.total - counts.pass - counts.fail - counts.blocked - counts.na;
  return [
    `${counts.pass} of ${counts.total} passed`,
    ...(counts.fail > 0 ? [`${counts.fail} failed`] : []),
    ...(counts.blocked > 0 ? [`${counts.blocked} blocked`] : []),
    ...(counts.na > 0 ? [`${counts.na} N/A`] : []),
    ...(open > 0 ? [`${open} not tested`] : []),
  ].join(' · ');
}

/** Where the checklist came from (§3.3): the team's file at the base ref, the built-in one, or the tester's own. */
function source(session: ReviewSession): string {
  const { kind, name } = session.checklist;
  if (kind === 'file')
    return `Checklist: ${quiet(inline(name))}, from the team's project file on ${quiet(inline(session.checklist.source?.ref ?? session.baseRef))}`;
  if (kind === 'builtIn') return `Checklist: ${inline(name)} (built in)`;
  return `Checklist: ${inline(name)} (added by the tester)`;
}

/** A target URL as posted: without its query or fragment, which may hold a token or a customer's data. */
const postedUrl = (url: string): string => url.replace(/[?#][\s\S]*$/, '');

/** Who tested, on what and where. */
function testedBy(session: ReviewSession, login: string): string {
  const { os, browser } = session.environment;
  const where = [inline(os), ...(browser === null ? [] : [inline(browser)])].join(' · ');
  const { target } = session;
  const at =
    target.kind === 'url'
      ? `, at ${inline(postedUrl(target.url))}`
      : target.kind === 'site'
        ? `, on its local branch site ${inline(target.branch)}`
        : '';
  return `Tested by @${inline(login)} on ${where}${at}`;
}

const moreSteps = (count: number): string => `… and ${count} more ${count === 1 ? 'step' : 'steps'}`;

/**
 * `head`, then `rows` (one per line, after `rowsHead` when given), then `tail`, as blocks; rows are left out from the
 * end, with a line saying how many, until the body fits in POSTED_BODY_MAX.
 */
function fitted(head: string, rows: readonly string[], tail: string, rowsHead = ''): string {
  const body = (kept: number): string =>
    [
      head,
      [rowsHead, ...rows.slice(0, kept)].filter(Boolean).join('\n'),
      kept < rows.length ? moreSteps(rows.length - kept) : '',
      tail,
    ]
      .filter(Boolean)
      .join('\n\n');
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (body(mid).length <= POSTED_BODY_MAX) low = mid;
    else high = mid - 1;
  }
  return body(low);
}

const TABLE_HEAD = '| Step | Result | Note |\n| --- | --- | --- |';

const tableRows = (session: ReviewSession): string[] =>
  session.steps.map(
    (step) =>
      `| ${stepTitle(step)} | ${step.result === null ? 'Not tested' : RESULT_TEXT[step.result]} | ${inline(step.note)} |`,
  );

export interface SignOffInput {
  session: ReviewSession;
  account: Pick<Account, 'login' | 'auth'>;
  verdict: Verdict;
  /** The tester's summary as they typed it. */
  summary: string;
  /** The tester's earlier sign-offs on this pull request, newest first. */
  history: readonly Pick<ReviewSubmission, 'verdict' | 'sha' | 'at'>[];
}

/** Exactly what a sign-off posts: the review, the check run or status, and the summary comment. */
export function signOffText({ session, account, verdict, summary, history }: SignOffInput): ReviewPostedText {
  const posts = VERDICT_POSTS[verdict];
  const counts = stepCounts(session.steps);
  const heading = `**${VERDICT_TEXT[verdict]}** · Tested ${shortSha(session.testedSha)} · ${tally(counts)}`;
  const footer = `${source(session)}\n\n${testedBy(session, account.login)}`;

  const problems = session.steps
    .filter((step) => step.result === 'fail' || step.result === 'blocked')
    .map((step) => {
      const note = inline(step.note);
      return `- ${RESULT_TEXT[step.result!]}: ${stepTitle(step)}${note === '' ? '' : ` — ${note}`}`;
    });
  const review = {
    event: posts.event,
    body: fitted([heading, prose(summary)].filter(Boolean).join('\n\n'), problems, footer),
  };

  const rows = tableRows(session);
  let record: SubmitRecord;
  if (account.auth === 'token')
    record =
      posts.status === null
        ? { kind: 'none' }
        : {
            kind: 'status',
            context: session.checklist.check,
            state: posts.status,
            description: tally(counts),
          };
  else
    record = {
      kind: 'checkRun',
      name: session.checklist.check,
      conclusion: posts.conclusion,
      title: tally(counts),
      // No `actions`: a re-run request arrives as a webhook, which a desktop app can't receive.
      summary: fitted(
        source(session),
        rows,
        `${testedBy(session, account.login)}\n\nTo test again, start a new session in ${brand.name}: this check isn't re-run from GitHub.`,
        TABLE_HEAD,
      ),
    };

  const earlier = history
    .slice(0, HISTORY_MAX)
    .map((sub) => `- ${VERDICT_TEXT[sub.verdict]} on ${shortSha(sub.sha)}, ${sub.at.slice(0, 10)}`);
  const comment = {
    body: fitted(
      `${SUMMARY_COMMENT_MARKER}\n${heading}\n\n${source(session)}`,
      rows,
      [
        testedBy(session, account.login),
        ...(earlier.length > 0 ? [`**Earlier sign-offs**\n${earlier.join('\n')}`] : []),
      ].join('\n\n'),
      TABLE_HEAD,
    ),
  };
  return { review, record, comment };
}

// Review Phase 2 plan §3.4: Export evidence's report.md escapes as the posted text does.
export { inline, postedUrl, quiet, RESULT_TEXT, source as checklistSource, stepTitle };
