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

import type { ReviewEvidenceRow } from '#core/store/types';
import { errnoCode } from '#core/themes/util';
import { writeAtomically } from '#core/util/atomic-write';
import {
  checklistSource,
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

/** How many exports of one session a folder can take: the plain name, then -2 … -20. */
const EXPORTS_MAX = 20;

export interface EvidenceExportInput {
  session: ReviewSession;
  /** The session's screenshots, oldest first. */
  evidence: readonly ReviewEvidenceRow[];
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

function target(session: ReviewSession): string {
  const { target } = session;
  if (target.kind === 'url') return inline(postedUrl(target.url));
  if (target.kind === 'site') return `its local branch site ${inline(target.branch)}`;
  return 'Not given';
}

/** report.md: the commit, base, target, tester and environment, then the checklist's table with each step's images. */
function report(
  session: ReviewSession,
  tester: string | null,
  images: ReadonlyMap<string, string[]>,
): string {
  const { os, browser } = session.environment;
  const steps = new Set(session.steps.map((step) => step.id));
  const others = [...images].filter(([stepId]) => !steps.has(stepId)).flatMap(([, names]) => names);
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
    '| Step | Result | Note | Screenshots |',
    '| --- | --- | --- | --- |',
    ...session.steps.map(
      (step) =>
        `| ${stepTitle(step)} | ${step.result === null ? 'Not tested' : RESULT_TEXT[step.result]} | ${inline(step.note)} | ${(images.get(step.id) ?? []).join(', ')} |`,
    ),
    ...(others.length > 0
      ? ['', `Screenshots of steps no longer in the checklist: ${others.join(', ')}`]
      : []),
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
  const rank = (row: ReviewEvidenceRow): number => order.get(row.stepId) ?? session.steps.length;
  const sorted = [...input.evidence].sort((a, b) => rank(a) - rank(b));

  const images = new Map<string, string[]>();
  let written = 0;
  for (const row of sorted) {
    const bytes = await input.read(row);
    if (bytes === null) continue;
    const stepId = REVIEW_ID_PATTERN.test(row.stepId) ? row.stepId : 'step';
    const name = `${String(written + 1).padStart(2, '0')}-${stepId}.${EVIDENCE_EXTENSIONS[row.mime]}`;
    await writeAtomically(path.join(dir, name), bytes, { what: 'A screenshot' });
    written++;
    const label = row.sha === session.testedSha ? name : `${name} (from ${shortSha(row.sha)})`;
    images.set(row.stepId, [...(images.get(row.stepId) ?? []), label]);
  }
  await writeAtomically(path.join(dir, 'report.md'), report(session, input.tester, images), {
    what: 'The evidence report',
  });
  return { folder: path.join(folder.chosen, leaf), files: written + 1 };
}
