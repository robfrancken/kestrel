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
import { signsWithCheckRuns, type HostingCapabilities } from './hosting/api';

// Review design §3.5: the Markdown a sign-off posts, which the finish dialog shows as text first. The review carries
// the verdict, the tally, the failing and blocked steps and the tester's summary; the check run and the summary comment
// carry the full table. Every part names the checklist's source and marks the tester's own steps (§3.3). Step titles
// and notes are escaped for tables and HTML; a mention in text that came from the repository never pings anyone (the
// tester's own words keep theirs); every body stays below GitHub's limit.
//
// Review Phase 2 plan §3.1, §3.2, §3.4 and §3.6: every part names the base it was tested against, and the check run
// ends with a marker the deploy gate reads it from (a commit status's description ends `· base <ref>` when it fits).
// A session made by Update says where from, and marks carried results and steps to re-test; the pull request's own
// checkboxes are labelled; each step's screenshots are counted, never uploaded.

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
export const inline = (text: string): string =>
  text
    .replace(/[\\|]/g, (c) => `\\${c}`)
    .replace(/</g, '&lt;')
    .replace(/\s*[\r\n]+\s*/g, ' ')
    .trim();

/**
 * Text from the repository (after `inline`), posted under the tester's name: it mentions no one (a zero-width
 * non-joiner after `@`), references no issue (`#12`, `acme/shop#3`, `GH-4`), and makes no link, image or autolink
 * (`[`, `]` and `!` escaped, `://` and `www.` broken), so a checklist or a checkbox can't post any (security review of
 * #301).
 */
export const quiet = (text: string): string =>
  text
    .replace(/[[\]!]/g, (c) => `\\${c}`)
    .replace(/@/g, '@\u200c')
    .replace(/#(?=\d)/g, '#\u200c')
    .replace(/\b(GH)-(?=\d)/gi, '$1\u200c-')
    .replace(/:\/\//g, ':\u200c//')
    .replace(/\b(www)\./gi, '$1\u200c.');

/** The tester's summary: its lines and mentions kept, no HTML. */
const prose = (text: string): string => text.replace(/</g, '&lt;').trim();

const stepTitle = (step: ReviewStep): string => {
  if (step.addedByTester) return `${inline(step.title)} · *Added by the tester*`;
  const title = quiet(inline(step.title));
  return step.fromPullRequest ? `${title} · *From the pull request*` : title;
};

/** A result Update carried from an older commit, untouched since (setting the step again clears `previous`). */
export const isCarried = (step: ReviewStep): boolean =>
  !step.retest && step.previous !== null && step.result !== null;

/**
 * The marker a check run's summary ends with, which the deploy gate reads the base from (§3.2): the base as a JSON
 * string with `<` and `>` escaped, so no ref can close the comment (`a-->b`), and the head unquoted.
 */
export function checkMarker(base: string, head: string): string {
  const quoted = JSON.stringify(base).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<!-- suite:review-check v1 base=${quoted} head=${head} -->`;
}

/**
 * Review Phase 3 plan §3.3.5 (security review of #358): the head the tester approved, which only a GitLab Approve
 * writes in its note, Comment only carries forward, and Request changes drops. GitLab's approvals carry no commit,
 * and the gate counts an approval only for the head this marker names; it goes just before the check's marker.
 */
export const approvedMarker = (head: string): string => `<!-- suite:review-approved head=${head} -->`;

/** GitHub's limit for a commit status's description. */
const STATUS_DESCRIPTION_MAX = 140;

const baseLine = (session: ReviewSession): string => `Base: ${quiet(inline(session.baseRef))}`;

/** "Updated from 3f2a1c0: 2 of 7 steps tested again", for a session Update made; '' otherwise. */
function updatedLine(session: ReviewSession): string {
  if (session.updatedFrom === null) return '';
  const total = session.steps.length;
  const carried = session.steps.filter(isCarried).length;
  return `Updated from ${shortSha(session.updatedFrom.sha)}: ${total - carried} of ${total} steps tested again`;
}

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

/** The status's description: the tally, then `· base <ref>` when it fits, which the gate reads in token mode. */
function statusDescription(tallyText: string, base: string): string {
  const withBase = `${tallyText} · base ${base}`;
  return withBase.length <= STATUS_DESCRIPTION_MAX ? withBase : tallyText;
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

function resultCell(step: ReviewStep): string {
  if (step.result === null) return step.retest ? 'To re-test' : 'Not tested';
  return isCarried(step)
    ? `${RESULT_TEXT[step.result]} (carried from ${shortSha(step.previous!.sha)})`
    : RESULT_TEXT[step.result];
}

/** The note, and how many screenshots the tester kept for the step (RV6: they stay on the tester's machine). */
function noteCell(step: ReviewStep, login: string): string {
  const shots =
    step.evidence > 0
      ? `${step.evidence} ${step.evidence === 1 ? 'screenshot' : 'screenshots'} kept by @${inline(login)}`
      : '';
  return [inline(step.note), shots].filter(Boolean).join(' · ');
}

const tableRows = (session: ReviewSession, login: string): string[] =>
  session.steps.map((step) => `| ${stepTitle(step)} | ${resultCell(step)} | ${noteCell(step, login)} |`);

export interface SignOffInput {
  session: ReviewSession;
  account: Pick<Account, 'login' | 'auth'>;
  /** What the code host can do: a check run needs `checkRuns` and an App sign-in, else the record is a status. */
  capabilities: Pick<HostingCapabilities, 'checkRuns'>;
  verdict: Verdict;
  /** The tester's summary as they typed it. */
  summary: string;
  /** The tester's earlier sign-offs on this pull request, newest first. */
  history: readonly Pick<ReviewSubmission, 'verdict' | 'sha' | 'at'>[];
}

/** Exactly what a sign-off posts: the review, the check run or status, and the summary comment. */
export function signOffText({
  session,
  account,
  capabilities,
  verdict,
  summary,
  history,
}: SignOffInput): ReviewPostedText {
  const posts = VERDICT_POSTS[verdict];
  const counts = stepCounts(session.steps);
  const heading = [
    `**${VERDICT_TEXT[verdict]}** · Tested ${shortSha(session.testedSha)} · ${tally(counts)}`,
    updatedLine(session),
  ]
    .filter(Boolean)
    .join('\n');
  const origin = `${source(session)}\n${baseLine(session)}`;
  const footer = `${origin}\n\n${testedBy(session, account.login)}`;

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

  const rows = tableRows(session, account.login);
  let record: SubmitRecord;
  if (!signsWithCheckRuns(capabilities, account))
    record =
      posts.status === null
        ? { kind: 'none' }
        : {
            kind: 'status',
            context: session.checklist.check,
            state: posts.status,
            description: statusDescription(tally(counts), session.baseRef),
          };
  else
    record = {
      kind: 'checkRun',
      name: session.checklist.check,
      conclusion: posts.conclusion,
      title: tally(counts),
      // No `actions`: a re-run request arrives as a webhook, which a desktop app can't receive.
      summary: fitted(
        [updatedLine(session), origin].filter(Boolean).join('\n'),
        rows,
        `${testedBy(session, account.login)}\n\nTo test again, start a new session in ${brand.name}: this check isn't re-run from GitHub.\n${checkMarker(session.baseRef, session.testedSha)}`,
        TABLE_HEAD,
      ),
    };

  const earlier = history
    .slice(0, HISTORY_MAX)
    .map((sub) => `- ${VERDICT_TEXT[sub.verdict]} on ${shortSha(sub.sha)}, ${sub.at.slice(0, 10)}`);
  const comment = {
    body: fitted(
      `${SUMMARY_COMMENT_MARKER}\n${heading}\n\n${origin}`,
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
export { postedUrl, RESULT_TEXT, source as checklistSource, stepTitle };
