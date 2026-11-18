import { brand } from '@suite/brand';
import {
  DEFAULT_CHECK_NAME,
  ProjectFileSchema,
  REVIEW_ID_PATTERN,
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
// none either, with the problem (and the line of a syntax error) for the banner. Messages never quote the file's values,
// but for a checklist's id, a short slug (REVIEW_ID_PATTERN). Hunt 6, design call 15: a problem in a checklist says in
// plain words which checklist and step, and what's wrong, with zod's own text after.

/** The project file in the repository (suite integration §3.2), as a contents API path: always with '/'. */
export const PROJECT_FILE_PATH = `.${brand.executableName}/project.json`;

type Issue = z.ZodError['issues'][number];

/** A union's issue (a step is a title or an object): the branch that got furthest, so its field can be named. */
function deepest(issue: Issue): Issue {
  if (issue.code !== 'invalid_union') return issue;
  const inner = issue.errors
    .flat()
    .reduce<Issue | null>(
      (best, each) => (best === null || each.path.length > best.path.length ? each : best),
      null,
    );
  return inner !== null && inner.path.length > 0 ? { ...inner, path: [...issue.path, ...inner.path] } : issue;
}

/** The value at `path` in the parsed JSON, or undefined. */
function valueAt(value: unknown, path: readonly PropertyKey[]): unknown {
  let at = value;
  for (const key of path) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<PropertyKey, unknown>)[key];
  }
  return at;
}

const KINDS: Partial<Record<string, string>> = {
  array: 'a list',
  object: 'an object',
  string: 'text',
  boolean: 'true or false',
};

/** What's wrong with a value, after its subject: "is missing", "is too long", "isn't a list". */
function wrong(issue: Issue, value: unknown, plural: boolean): string {
  const [is, isnt] = plural ? ['are', 'aren’t'] : ['is', 'isn’t'];
  if (value === undefined) return `${is} missing`;
  if (issue.code === 'too_small') return Number(issue.minimum) <= 1 ? `${is} empty` : `${is} too short`;
  if (issue.code === 'too_big') return Array.isArray(value) ? `${is} more than allowed` : `${is} too long`;
  if (issue.code === 'invalid_type') return `${isnt} ${KINDS[issue.expected] ?? 'valid'}`;
  if (issue.code === 'invalid_format') return `${isnt} in the right form`;
  return `${isnt} valid`;
}

/**
 * A problem in a checklist in plain words ("Checklist 1 (smoke), step 3: its title is missing."), or null for one
 * elsewhere in the section. The checklist is named by its place and, while it is valid, its id.
 */
function checklistProblem(section: unknown, issue: Issue): string | null {
  const [list, index, ...rest] = issue.path;
  if (list !== 'checklists' || typeof index !== 'number') return null;
  const id = valueAt(section, ['checklists', index, 'id']);
  const named = `Checklist ${index + 1}${typeof id === 'string' && REVIEW_ID_PATTERN.test(id) ? ` (${id})` : ''}`;
  const value = valueAt(section, issue.path);
  const [field, step, stepField] = rest;
  if (field === undefined) return `${named} ${wrong(issue, value, false)}.`;
  if (field === 'steps' && step === undefined) {
    if (issue.code === 'too_small') return `${named} has no steps.`;
    if (issue.code === 'too_big') return `${named} has too many steps.`;
  }
  if (field === 'steps' && typeof step === 'number') {
    const at = `${named}, step ${step + 1}`;
    if (stepField === undefined) return `${at} ${wrong(issue, value, false)}.`;
    const what = String(stepField);
    return `${at}: its ${what} ${wrong(issue, value, what.endsWith('s'))}.`;
  }
  const what = String(field);
  return `${named}: its ${what} ${wrong(issue, value, what.endsWith('s'))}.`;
}

/** The first issue as the banner shows it: plain words for one in a checklist, then the key path and zod's text. */
const issueText = (prefix: string[], error: z.ZodError, section?: unknown): string => {
  const first = error.issues[0];
  const issue = first === undefined ? undefined : deepest(first);
  const where = [...prefix, ...(issue?.path ?? []).map(String)];
  const details = `${where.length === 0 ? 'the file' : where.join('.')}: ${issue?.message ?? 'invalid'}`;
  const plain = issue === undefined || section === undefined ? null : checklistProblem(section, issue);
  return plain === null ? details : `${plain} (${details})`;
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
  if (!section.success) return none({ message: issueText(['review'], section.error, raw), line: null });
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
