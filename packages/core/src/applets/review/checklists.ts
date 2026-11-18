import { brand } from '@suite/brand';
import {
  DEFAULT_CHECK_NAME,
  ProjectFileSchema,
  ReviewSectionSchema,
  reviewChecklists,
  type BaseChecklists,
  type RepoRef,
  type ReviewRole,
  type ReviewSection,
} from '@suite/contracts';
import type { z } from 'zod';

import { jsonErrorOffset } from '#core/util/json-error';
import type { HostingApi } from './hosting/api';

// Review design §3.3 (RV4): the checklists count only from the pull request's base branch, read through the contents
// API at the base ref, so a pull request can't weaken its own checks. No file gives no checklists; an invalid one gives
// none either, with the problem (and the line of a syntax error) for the banner. Messages never quote the file's values.

/** The project file in the repository (suite integration §3.2), as a contents API path: always with '/'. */
export const PROJECT_FILE_PATH = `.${brand.executableName}/project.json`;

const issueText = (prefix: string[], error: z.ZodError): string => {
  const issue = error.issues[0];
  const where = [...prefix, ...(issue?.path ?? []).map(String)];
  return `${where.length === 0 ? 'the file' : where.join('.')}: ${issue?.message ?? 'invalid'}`;
};

/**
 * The checklists, and each one's own roles as the file writes them (review Phase 3 plan §3.2.3): whose its check is,
 * which the contract's normalised checklist doesn't keep (its steps carry the roles they take).
 */
export interface ChecklistsRead {
  base: BaseChecklists;
  roles: ReadonlyMap<string, readonly ReviewRole[]>;
}

/** The base ref's file text as checklists (the read itself is the caller's). */
export const checklistsFromFile = (text: string, source: { ref: string; sha: string }): BaseChecklists =>
  readFile(text, source).base;

function readFile(text: string, source: { ref: string; sha: string }): ChecklistsRead {
  const none = (problem: BaseChecklists['problem']): ChecklistsRead => ({
    base: { checklists: [], check: DEFAULT_CHECK_NAME, source, problem },
    roles: new Map(),
  });
  const body = text.replace(/^\uFEFF/, '');
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    const offset = jsonErrorOffset(body);
    const line = offset === null ? null : body.slice(0, offset).split('\n').length;
    return none({ message: 'The project file is not valid JSON', line });
  }
  const file = ProjectFileSchema.safeParse(value);
  if (!file.success) return none({ message: issueText([], file.error), line: null });
  const raw = (value as Record<string, unknown>)['review'];
  if (raw === undefined) return none(null);
  const section = ReviewSectionSchema.safeParse(raw);
  if (!section.success) return none({ message: issueText(['review'], section.error), line: null });
  // zod's output, so titles, names and check names come trimmed.
  const parsed: ReviewSection = section.data;
  return {
    base: {
      checklists: reviewChecklists(parsed),
      check: parsed.check ?? DEFAULT_CHECK_NAME,
      source,
      problem: null,
    },
    roles: new Map((parsed.checklists ?? []).map((checklist) => [checklist.id, checklist.roles ?? []])),
  };
}

/** The checklists at `baseRef`, with each one's own roles. */
export async function readChecklists(
  api: HostingApi,
  accountId: string,
  repository: RepoRef,
  baseRef: string,
  signal: AbortSignal,
): Promise<ChecklistsRead> {
  const file = await api.file(accountId, repository, PROJECT_FILE_PATH, baseRef, signal);
  if (file === null)
    return {
      base: { checklists: [], check: DEFAULT_CHECK_NAME, source: null, problem: null },
      roles: new Map(),
    };
  return readFile(file.text, { ref: baseRef, sha: file.sha });
}

export const baseChecklists = async (...args: Parameters<typeof readChecklists>): Promise<BaseChecklists> =>
  (await readChecklists(...args)).base;

/**
 * Review Phase 3 plan §3.2.3 and the coordinator's decision on the security review of #369: how many steps for the
 * check's role (the checklist's own roles, else QA) a session's mode left out. A step for another role left out
 * doesn't count: a QA session of a checklist that also has product steps posts the QA check once its QA steps are
 * done. A step with no roles is for everyone, so it is never left out.
 */
export function checkStepsLeftOut(
  steps: readonly { roles: readonly ReviewRole[] }[],
  kept: readonly unknown[],
  checklistRoles: readonly ReviewRole[],
): number {
  const ofCheck: readonly ReviewRole[] = checklistRoles.length > 0 ? checklistRoles : ['qa'];
  return steps.filter((step) => !kept.includes(step) && step.roles.some((role) => ofCheck.includes(role)))
    .length;
}
