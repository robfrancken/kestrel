import { brand } from '@suite/brand';
import {
  DEFAULT_CHECK_NAME,
  ProjectFileSchema,
  ReviewSectionSchema,
  reviewChecklists,
  type BaseChecklists,
  type RepoRef,
  type ReviewSection,
} from '@suite/contracts';
import type { z } from 'zod';

import { jsonErrorOffset } from '#core/util/json-error';
import type { GitHubApi } from './github/api';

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

/** The base ref's file text as checklists (the read itself is the caller's). */
export function checklistsFromFile(text: string, source: { ref: string; sha: string }): BaseChecklists {
  const none = (problem: BaseChecklists['problem']): BaseChecklists => ({
    checklists: [],
    check: DEFAULT_CHECK_NAME,
    source,
    problem,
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
  // The parsed value, not zod's output: reviewChecklists works on the section as written.
  const written = raw as ReviewSection;
  return {
    checklists: reviewChecklists(written),
    check: written.check ?? DEFAULT_CHECK_NAME,
    source,
    problem: null,
  };
}

export async function baseChecklists(
  github: GitHubApi,
  accountId: string,
  repository: RepoRef,
  baseRef: string,
  signal: AbortSignal,
): Promise<BaseChecklists> {
  const file = await github.file(accountId, repository, PROJECT_FILE_PATH, baseRef, signal);
  if (file === null) return { checklists: [], check: DEFAULT_CHECK_NAME, source: null, problem: null };
  return checklistsFromFile(file.text, { ref: baseRef, sha: file.sha });
}
