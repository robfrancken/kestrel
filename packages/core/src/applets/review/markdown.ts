import { brand } from '@suite/brand';
import {
  EXPLORE_COMMENT_MARKER,
  NOTE_KINDS,
  POSTED_BODY_MAX,
  stepCounts,
  SUMMARY_COMMENT_MARKER,
  VERDICT_POSTS,
  type Account,
  type ExploreState,
  type NoteKind,
  type ReviewCaptureSummary,
  type ReviewFindingSummary,
  type ReviewNote,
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
// and notes are escaped for tables and HTML; a mention never pings anyone and a reference never links, in text that
// came from the repository or in the tester's notes (testerLine, hunt 6 design call 13); the tester's summary and the
// steps they added keep theirs. Every body stays below GitHub's limit. The check run and the summary comment
// list the findings filed in the session (hunt 6, design call 16).
//
// Review Phase 2 plan §3.1, §3.2, §3.4 and §3.6: every part names the base it was tested against, and the check run
// ends with a marker the deploy gate reads it from (a commit status's description ends `· base <ref>` when it fits).
// A session made by Update says where from, and marks carried results and steps to re-test; the pull request's own
// checkboxes are labelled; each step's screenshots are counted, never uploaded.
//
// Review Phase 3 plan §3.2.1 and §3.2.3 (PR 9): a session tested in another mode than QA says so, and one whose mode
// left steps out says how many and posts no check run or status. An exploratory session's wrap-up is one comment: its
// time, commit and charter, its notes grouped by kind with their times, and the tester's summary. The charter and the
// notes post as plain text: no mention, image, link or reference (review focus 7). Each step's captures from the
// review window are counted (§3.1.6); no URL, console line or path from one is ever posted (RV6).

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
 * The zero-width non-joiners `quiet` uses: no mention after `@`, no reference before a digit after `#`, `!` or `&` or in
 * `GH-4`, and a commit SHA broken every six. An issue title takes only these, since GitHub shows a title's backslashes
 * as they are (security review of #393).
 */
export const unreferenced = (text: string): string =>
  text
    .replace(/@/g, '@\u200c')
    .replace(/([#&!])(?=\d)/g, '$1\u200c')
    .replace(/\b(GH)-(?=\d)/gi, '$1\u200c-')
    .replace(/[0-9a-f]{7,}/gi, (run) => run.replace(/(.{6})(?=.)/g, '$1\u200c'));

/**
 * Text from the repository (after `inline`), posted under the tester's name: it mentions no one (a zero-width
 * non-joiner after `@`), references no issue (`#12`, `acme/shop#3`, `GH-4`), and makes no link, image or autolink
 * (`[`, `]` and `!` escaped, `://` and `www.` broken), so a checklist or a checkbox can't post any (security review of
 * #301). Nor any of GitLab's own references (security review of #369): a label, milestone, snippet or `^`
 * (`~bug`, `%v1`, `$12`) escaped before a word or a quote, an epic (`&3`) and a merge request (`!12`, for older
 * self-managed hosts that ignore the escape) broken by a zero-width non-joiner, and a commit SHA (a run of seven or
 * more hex characters) broken every six. A GitLab quick action (`/close`) at the start of any line is escaped too
 * (the review of #390), so text kept on several lines runs none.
 */
export const quiet = (text: string): string =>
  unreferenced(
    text
      .replace(/^([ \t]*)\//gm, '$1\\/')
      .replace(/[[\]!]/g, (c) => `\\${c}`)
      .replace(/:\/\//g, ':\u200c//')
      .replace(/\b(www)\./gi, '$1\u200c.')
      .replace(/[~%$^](?=[\w"'])/g, (c) => `\\${c}`),
  );

/**
 * One line of the tester's notes as posted: a step's note, a finding's title and each line of its description, an
 * exploratory session's charter and notes. Hunt 6, design call 13: none of it links an issue or
 * pings anyone by accident (`#77`, `@bob`), as nothing from the repository does: `inline`'s escapes first (backslashes,
 * so none undoes one of quiet's: security review of #393), then quiet.
 */
export const testerLine = (text: string): string => quiet(inline(text));

/** The tester's summary: its lines and mentions kept, no HTML. */
const prose = (text: string): string => text.replace(/</g, '&lt;').trim();

const stepTitle = (step: ReviewStep): string => {
  // Phase 3 plan §3.2.4: a suggested title came from AI, from the pull request's own text, so it mentions and links
  // nothing.
  if (step.suggested) return `${quiet(inline(step.title))} · *Added by the tester (suggested)*`;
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
  if (kind === 'builtIn') return `Checklist: ${inline(name)} (built-in)`;
  return `Checklist: ${inline(name)} (added by the tester)`;
}

/** A target URL as posted: without its query or fragment, which may hold a token or a customer's data. */
const postedUrl = (url: string): string => url.replace(/[?#][\s\S]*$/, '');

/** An image as posted text names it (2.74.0): its reference and the digest's first 12 hex, which are enough to tell it. */
export const imageName = (image: { reference: string; digest: string }): string =>
  `${image.reference}@${image.digest.slice(0, 19)}…`;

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
        : target.kind === 'image'
          ? `, on the image ${inline(imageName(target))} built from ${inline(shortSha(session.testedSha))}`
          : '';
  return `Tested by @${inline(login)} on ${where}${at}`;
}

/**
 * Phase 3 plan §3.6: "Tested as Admin (persona)", or "Tested as Admin, Customer (personas)"; '' for none. The labels
 * are the project file's, so they mention and link nothing.
 */
export function testedAsLine(personas: readonly string[]): string {
  if (personas.length === 0) return '';
  const labels = personas.map((label) => quiet(inline(label))).join(', ');
  return `Tested as ${labels} (${personas.length === 1 ? 'persona' : 'personas'})`;
}

/** The status's description: the tally, then `· base <ref>` when it fits, which the gate reads in token mode. */
function statusDescription(tallyText: string, base: string): string {
  const withBase = `${tallyText} · base ${base}`;
  return withBase.length <= STATUS_DESCRIPTION_MAX ? withBase : tallyText;
}

const moreSteps = (count: number): string => `… and ${count} more ${count === 1 ? 'step' : 'steps'}`;
const moreNotes = (count: number): string => `… and ${count} more ${count === 1 ? 'note' : 'notes'}`;

/**
 * `head`, then `rows` (one per line, after `rowsHead` when given), then `tail`, as blocks; rows are left out from the
 * end, with a line saying how many (`more`), until the body fits in POSTED_BODY_MAX.
 */
function fitted(
  head: string,
  rows: readonly string[],
  tail: string,
  rowsHead = '',
  more = moreSteps,
): string {
  const body = (kept: number): string =>
    [
      head,
      [rowsHead, ...rows.slice(0, kept)].filter(Boolean).join('\n'),
      kept < rows.length ? more(rows.length - kept) : '',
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

/** Phase 3 plan §3.1.6: a step's captures, as posted text counts them (RV6: what they hold is never posted). */
export interface CaptureCount {
  captures: number;
  errors: number;
  failed: number;
}

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** "1 capture: 2 console errors, 1 failed request"; '' for none. */
function captureText(count: CaptureCount | undefined): string {
  if (count === undefined || count.captures === 0) return '';
  const found = [
    ...(count.errors > 0 ? [counted(count.errors, 'console error', 'console errors')] : []),
    ...(count.failed > 0 ? [counted(count.failed, 'failed request', 'failed requests')] : []),
  ];
  return `${counted(count.captures, 'capture', 'captures')}${found.length > 0 ? `: ${found.join(', ')}` : ''}`;
}

/** Each step's captures, from the session's capture summaries. */
export function captureCounts(
  summaries: readonly Pick<ReviewCaptureSummary, 'stepId' | 'counts'>[],
): Map<string, CaptureCount> {
  const counts = new Map<string, CaptureCount>();
  for (const { stepId, counts: each } of summaries) {
    const count = counts.get(stepId) ?? { captures: 0, errors: 0, failed: 0 };
    counts.set(stepId, {
      captures: count.captures + 1,
      errors: count.errors + each.errors,
      failed: count.failed + each.failed,
    });
  }
  return counts;
}

/**
 * The note, how many screenshots the tester kept for the step (RV6: they stay on the tester's machine), and its
 * captures' counts.
 */
function noteCell(step: ReviewStep, login: string, captures: CaptureCount | undefined): string {
  const shots =
    step.evidence > 0
      ? `${step.evidence} ${step.evidence === 1 ? 'screenshot' : 'screenshots'} kept by @${inline(login)}`
      : '';
  return [testerLine(step.note), shots, captureText(captures)].filter(Boolean).join(' · ');
}

const tableRows = (
  session: ReviewSession,
  login: string,
  captures: ReadonlyMap<string, CaptureCount>,
): string[] =>
  session.steps.map(
    (step) =>
      `| ${stepTitle(step)} | ${resultCell(step)} | ${noteCell(step, login, captures.get(step.id))} |`,
  );

/**
 * "Tested in product mode · 3 steps for QA weren't in this session, so no QA check is posted" (Phase 3 plan §3.2.3):
 * the mode, unless QA, and the steps for the check's role it left out; '' for a QA session that kept them all.
 */
function modeLine(session: Pick<ReviewSession, 'mode' | 'checklist'>, leftOut: number): string {
  const check = quiet(inline(session.checklist.check));
  const left =
    leftOut === 1
      ? `1 step for ${check} wasn’t in this session, so no ${check} check is posted`
      : `${leftOut} steps for ${check} weren’t in this session, so no ${check} check is posted`;
  return [session.mode === 'qa' ? '' : `Tested in ${session.mode} mode`, leftOut > 0 ? left : '']
    .filter(Boolean)
    .join(' · ');
}

export interface SignOffInput {
  session: ReviewSession;
  /** Phase 3 plan §3.2.3: how many of the checklist's steps the session's mode left out; then no record is posted. */
  leftOut?: number;
  /** Phase 3 plan §3.1.6: each step's captures (captureCounts). */
  captures?: ReadonlyMap<string, CaptureCount>;
  account: Pick<Account, 'login' | 'auth'>;
  /**
   * What the code host can do: a check run needs `checkRuns` and an App sign-in, else the record is a status. Without
   * `requestChanges` (GitLab) there is no review body, so the tester's summary goes in the comment, the one note.
   */
  capabilities: Pick<HostingCapabilities, 'checkRuns' | 'requestChanges'>;
  verdict: Verdict;
  /** The tester's summary as they typed it. */
  summary: string;
  /** The tester's earlier sign-offs on this pull request, newest first. */
  history: readonly Pick<ReviewSubmission, 'verdict' | 'sha' | 'at'>[];
  /** Phase 3 plan §3.6: the labels of the personas the session's review windows signed in as. */
  personas?: readonly string[];
  /** Hunt 6, design call 16: the findings filed in the session, oldest first. */
  findings?: readonly SignOffFinding[];
}

/** What a sign-off says of a finding: its title, its step, and where it was posted. */
export type SignOffFinding = Pick<ReviewFindingSummary, 'title' | 'stepId' | 'posted'>;

/** How many findings a sign-off lists; the rest are counted. */
const FINDINGS_LISTED = 10;

/** The session's findings, each by its title and step, and the newest place it was posted; '' for none. */
function findingsText(steps: readonly ReviewStep[], findings: readonly SignOffFinding[]): string {
  if (findings.length === 0) return '';
  const lines = findings.slice(0, FINDINGS_LISTED).map((finding) => {
    const index = steps.findIndex((step) => step.id === finding.stepId);
    const step = index < 0 ? '' : ` · step ${index + 1}, ${quiet(inline(steps[index]!.title))}`;
    const post = finding.posted.at(-1);
    const where = post ? ` · posted as ${post.as === 'issue' ? 'an issue' : 'a comment'}: ${post.url}` : '';
    return `- ${testerLine(finding.title)}${step}${where}`;
  });
  const left = findings.length - FINDINGS_LISTED;
  return [
    `**Findings filed in this session** (${findings.length})`,
    ...lines,
    ...(left > 0 ? [`… and ${left} more`] : []),
  ].join('\n');
}

/** Exactly what a sign-off posts: the review, the check run or status, and the summary comment. */
export function signOffText({
  session,
  leftOut = 0,
  captures = new Map(),
  account,
  capabilities,
  verdict,
  summary,
  history,
  personas = [],
  findings = [],
}: SignOffInput): ReviewPostedText {
  const posts = VERDICT_POSTS[verdict];
  const counts = stepCounts(session.steps);
  const heading = [
    `**${VERDICT_TEXT[verdict]}** · Tested ${shortSha(session.testedSha)} · ${tally(counts)}`,
    updatedLine(session),
  ]
    .filter(Boolean)
    .join('\n');
  const origin = [source(session), baseLine(session), modeLine(session, leftOut)].filter(Boolean).join('\n');
  const tester = [testedBy(session, account.login), testedAsLine(personas)].filter(Boolean).join('\n');
  const footer = `${origin}\n\n${tester}`;
  const filed = findingsText(session.steps, findings);

  const problems = session.steps
    .filter((step) => step.result === 'fail' || step.result === 'blocked')
    .map((step) => {
      const note = testerLine(step.note);
      return `- ${RESULT_TEXT[step.result!]}: ${stepTitle(step)}${note === '' ? '' : ` — ${note}`}`;
    });
  const review = {
    event: posts.event,
    body: fitted([heading, prose(summary)].filter(Boolean).join('\n\n'), problems, footer),
  };

  const rows = tableRows(session, account.login, captures);
  let record: SubmitRecord;
  // A session that left steps out never posts the check: it would pass a check nobody ran in full (§3.2.3).
  if (leftOut > 0) record = { kind: 'none' };
  else if (!signsWithCheckRuns(capabilities, account))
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
        [
          filed,
          `${tester}\n\nTo test again, start a new session in ${brand.name}: this check isn't re-run from GitHub.\n${checkMarker(session.baseRef, session.testedSha)}`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        TABLE_HEAD,
      ),
    };

  const earlier = history
    .slice(0, HISTORY_MAX)
    .map((sub) => `- ${VERDICT_TEXT[sub.verdict]} on ${shortSha(sub.sha)}, ${sub.at.slice(0, 10)}`);
  // Security review of #358: on a host with no review body the comment is the only text, so it carries the summary
  // once, instead of the review's whole body repeating the verdict, the checklist and who tested.
  const summaryText = capabilities.requestChanges ? '' : prose(summary);
  const comment = {
    body: fitted(
      [`${SUMMARY_COMMENT_MARKER}\n${heading}`, summaryText, origin].filter(Boolean).join('\n\n'),
      rows,
      [filed, tester, ...(earlier.length > 0 ? [`**Earlier sign-offs**\n${earlier.join('\n')}`] : [])]
        .filter(Boolean)
        .join('\n\n'),
      TABLE_HEAD,
    ),
  };
  return { review, record, comment };
}

const NOTE_HEADINGS: Record<NoteKind, string> = {
  bug: 'Bugs',
  question: 'Questions',
  idea: 'Ideas',
  note: 'Notes',
};

const minutes = (ms: number): number => Math.round(ms / 60_000);

/** The marker that, with the tester's login, finds a session's wrap-up comment, so a second wrap-up updates it. */
export const exploreMarker = (sessionId: string): string =>
  `${EXPLORE_COMMENT_MARKER} session=${sessionId} -->`;

export interface WrapUpInput {
  session: ReviewSession & { explore: ExploreState };
  /** Oldest first. */
  notes: readonly Pick<ReviewNote, 'kind' | 'text' | 'evidenceId' | 'elapsedMs'>[];
  login: string;
  /** The tester's summary as they typed it. */
  summary: string;
  /** The timer's time the wrap-up states. */
  elapsedMs: number;
  /** Phase 3 plan §3.1.6: the session's captures, counted (they all belong to its one step). */
  captures?: CaptureCount;
}

/** Phase 3 plan §3.2.1: the one comment an exploratory session's wrap-up posts. */
export function wrapUpText({ session, notes, login, summary, elapsedMs, captures }: WrapUpInput): string {
  const { explore } = session;
  const title = [
    `**Exploratory session** · ${minutes(elapsedMs)} of ${explore.minutes} min · ${shortSha(session.testedSha)} (base ${quiet(inline(session.baseRef))})`,
    modeLine(session, 0),
  ]
    .filter(Boolean)
    .join('\n');
  const head = `${exploreMarker(session.id)}\n${title}\n\nCharter: ${testerLine(explore.charter)}`;
  // Grouped by kind, each group under its heading, a blank line between groups.
  const rows = NOTE_KINDS.flatMap((kind) =>
    notes
      .filter((note) => note.kind === kind)
      .map((note, i) => {
        const line = `- ${minutes(note.elapsedMs)} min · ${testerLine(note.text)}${note.evidenceId === null ? '' : ' · with a screenshot'}`;
        return i === 0 ? `**${NOTE_HEADINGS[kind]}**\n${line}` : line;
      }),
  ).map((row, i) => (i > 0 && row.startsWith('**') ? `\n${row}` : row));
  const shots = session.steps.reduce((sum, step) => sum + step.evidence, 0);
  const tail = [
    prose(summary),
    [
      shots > 0 ? `${counted(shots, 'screenshot', 'screenshots')} kept by @${inline(login)}` : '',
      captureText(captures),
    ]
      .filter(Boolean)
      .join(' · '),
    testedBy(session, login),
  ]
    .filter(Boolean)
    .join('\n\n');
  return fitted(head, rows, tail, '', moreNotes);
}

// Review Phase 2 plan §3.4: Export evidence's report.md escapes as the posted text does.
export { postedUrl, RESULT_TEXT, source as checklistSource, stepTitle };
