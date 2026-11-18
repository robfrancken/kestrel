import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import {
  repoSlug,
  REVIEW_ID_PATTERN,
  stepCounts,
  suiteError,
  type EvidenceExport,
  type ReviewSession,
} from '@suite/contracts';

import type { ReviewCaptureRow, ReviewEvidenceRow } from '#core/store/types';
import { errnoCode } from '#core/themes/util';
import { writeAtomically } from '#core/util/atomic-write';
import {
  checklistSource,
  imageName,
  inline,
  postedUrl,
  quiet,
  RESULT_TEXT,
  shortSha,
  stepTitle,
  tally,
} from '../markdown';
import { EVIDENCE_EXTENSIONS } from './files';

// Review Phase 2 plan §3.4, "Export" (REVIEW-12): a session's screenshots and a Markdown report, written into a new
// folder <owner>-<name>-<number>-<sha7> inside the one the user chose in main's folder dialog (the handler checked the
// `folder` grant and resolved its real path). An existing folder is never written into: the name gains -2 … -20
// instead, and a link there counts as taken. Owner, name and step ids are validated patterns and the rest comes from
// the core, so no file name comes from the user or from GitHub. The report escapes as posted text does (markdown.ts).
// Review Phase 3 plan §3.1.6: each capture from the review window adds <nn>-<stepId>-console.txt and
// <nn>-<stepId>-network.tsv, numbered as its screenshot, already redacted; a page's text never starts a line of its own.

/** How many exports of one session a folder can take: the plain name, then -2 … -20. */
const EXPORTS_MAX = 20;

export interface EvidenceExportInput {
  session: ReviewSession;
  /** The session's screenshots, oldest first. */
  evidence: readonly ReviewEvidenceRow[];
  /** The session's captures, oldest first. */
  captures: readonly ReviewCaptureRow[];
  /** The tester's login, when an account for the host is signed in. */
  tester: string | null;
  /** A stored screenshot's bytes; null when its file is gone. */
  read(row: ReviewEvidenceRow): Promise<Uint8Array | null>;
  /** The folder as the user chose it, and its real path. */
  folder: { chosen: string; real: string };
}

/** Makes the export's own folder in `real`, never one that exists; its name. */
async function newFolder(real: string, leaf: string): Promise<string> {
  for (let n = 1; n <= EXPORTS_MAX; n++) {
    const name = n === 1 ? leaf : `${leaf}-${n}`;
    try {
      // Not recursive: the chosen folder must be there, and only the new one is made.
      await mkdir(path.join(real, name));
      return name;
    } catch (error) {
      const code = errnoCode(error) ?? 'error';
      if (code !== 'EEXIST')
        throw suiteError('IO_ERROR', `The evidence folder could not be made (${code})`, { data: { code } });
    }
  }
  throw suiteError(
    'INVALID_INPUT',
    `That folder has ${EXPORTS_MAX} exports of this session already. Choose another folder.`,
  );
}

/**
 * A page's text in one field of a line: every control character (tabs, line breaks, `\v`, `\f`, U+0085, ESC …) and
 * line or paragraph separator becomes a space (security review of #365).
 */
// eslint-disable-next-line no-control-regex -- control characters are what it replaces
const field = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ');

/** A capture's console, one entry per line: time, level, text and where it came from. */
function consoleText(capture: ReviewCaptureRow): string {
  return [
    `# ${field(capture.url)} at ${capture.createdAt}, commit ${capture.sha}`,
    ...(capture.dropped.console > 0 ? [`# ${capture.dropped.console} older entries left out`] : []),
    ...capture.console.map(
      (entry) =>
        `${field(entry.at)} ${entry.level} ${field(entry.text)}${entry.source === null ? '' : ` (${field(entry.source.url)}:${entry.source.line})`}`,
    ),
    '',
  ].join('\n');
}

const NETWORK_COLUMNS = [
  'method',
  'url',
  'status',
  'type',
  'mime',
  'bytes',
  'ms',
  'failed',
  'blocked',
  'requestId',
];

/** A capture's requests as tab-separated values, with a header row. */
function networkTsv(capture: ReviewCaptureRow): string {
  // A cell a spreadsheet would read as a formula (`=`, `+`, `-`, `@`) starts with `'` instead.
  const cell = (value: string | number | boolean | null): string =>
    value === null ? '' : field(String(value)).replace(/^[=+\-@]/, "'$&");
  return [
    NETWORK_COLUMNS.join('\t'),
    ...capture.network.map((r) =>
      [r.method, r.url, r.status, r.type, r.mime, r.bytes, r.ms, r.failed, r.blocked, r.requestId]
        .map(cell)
        .join('\t'),
    ),
    '',
  ].join('\n');
}

function target(session: ReviewSession): string {
  const { target } = session;
  if (target.kind === 'url') return inline(postedUrl(target.url));
  if (target.kind === 'site') return `its local branch site ${inline(target.branch)}`;
  if (target.kind === 'image') return `the image ${inline(imageName(target))}`;
  return 'Not given';
}

/** report.md: the commit, base, target, tester and environment, then the checklist's table with each step's files. */
function report(
  session: ReviewSession,
  tester: string | null,
  listed: ReadonlyMap<string, string[]>,
): string {
  const { os, browser } = session.environment;
  const steps = new Set(session.steps.map((step) => step.id));
  const others = [...listed].filter(([stepId]) => !steps.has(stepId)).flatMap(([, names]) => names);
  return [
    `# ${repoSlug(session.repository)}#${session.number}: ${quiet(inline(session.title))}`,
    '',
    tally(stepCounts(session.steps)),
    '',
    `- Commit: ${session.testedSha}`,
    `- Base: ${quiet(inline(session.baseRef))}`,
    `- Target: ${target(session)}`,
    ...(tester === null ? [] : [`- Tester: @${inline(tester)}`]),
    `- OS: ${inline(os)}`,
    `- Browser: ${browser === null ? 'Not given' : inline(browser)}`,
    `- ${checklistSource(session)}`,
    '',
    '| Step | Result | Note | Evidence |',
    '| --- | --- | --- | --- |',
    ...session.steps.map(
      (step) =>
        `| ${stepTitle(step)} | ${step.result === null ? 'Not tested' : RESULT_TEXT[step.result]} | ${inline(step.note)} | ${(listed.get(step.id) ?? []).join(', ')} |`,
    ),
    ...(others.length > 0 ? ['', `Evidence of steps no longer in the checklist: ${others.join(', ')}`] : []),
    '',
  ].join('\n');
}

export async function exportEvidence(input: EvidenceExportInput): Promise<EvidenceExport> {
  const { session, folder } = input;
  const leaf = await newFolder(
    folder.real,
    `${session.repository.owner}-${session.repository.name}-${session.number}-${shortSha(session.testedSha)}`,
  );
  const dir = path.join(folder.real, leaf);
  // In the checklist's order, each step's oldest first.
  const order = new Map(session.steps.map((step, i) => [step.id, i]));
  const rank = (row: { stepId: string }): number => order.get(row.stepId) ?? session.steps.length;
  const byStep = <T extends { stepId: string }>(rows: readonly T[]): T[] =>
    [...rows].sort((a, b) => rank(a) - rank(b));

  const listed = new Map<string, string[]>();
  const note = (row: { stepId: string; sha: string }, name: string) => {
    const label = row.sha === session.testedSha ? name : `${name} (from ${shortSha(row.sha)})`;
    listed.set(row.stepId, [...(listed.get(row.stepId) ?? []), label]);
  };
  /** A screenshot's number, by its evidence id: its capture's files take it too. */
  const numbers = new Map<string, string>();
  let numbered = 0;
  let written = 0;
  for (const row of byStep(input.evidence)) {
    const bytes = await input.read(row);
    if (bytes === null) continue;
    const nn = String(++numbered).padStart(2, '0');
    const name = `${nn}-${safeStepId(row.stepId)}.${EVIDENCE_EXTENSIONS[row.mime]}`;
    await writeAtomically(path.join(dir, name), bytes, { what: 'A screenshot' });
    written++;
    numbers.set(row.id, nn);
    note(row, name);
  }
  for (const capture of byStep(input.captures)) {
    const nn =
      (capture.evidenceId === null ? undefined : numbers.get(capture.evidenceId)) ??
      String(++numbered).padStart(2, '0');
    const stem = `${nn}-${safeStepId(capture.stepId)}`;
    await writeAtomically(path.join(dir, `${stem}-console.txt`), consoleText(capture), {
      what: 'A console capture',
    });
    await writeAtomically(path.join(dir, `${stem}-network.tsv`), networkTsv(capture), {
      what: 'A network capture',
    });
    written += 2;
    note(capture, `${stem}-console.txt`);
    note(capture, `${stem}-network.tsv`);
  }
  await writeAtomically(path.join(dir, 'report.md'), report(session, input.tester, listed), {
    what: 'The evidence report',
  });
  return { folder: path.join(folder.chosen, leaf), files: written + 1 };
}

/** A step id as a file name takes it: the stored one when it has the pattern, which it always should. */
const safeStepId = (stepId: string): string => (REVIEW_ID_PATTERN.test(stepId) ? stepId : 'step');
