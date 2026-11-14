import {
  GitShaSchema,
  PULL_TITLE_MAX,
  PullNumberSchema,
  URL_MAX,
  isRefName,
  suiteError,
  type RepoRef,
} from '@suite/contracts';

import { isHostPage } from '#core/accounts/hosts';
import { cut } from '../text';
import type { PostedItem, RawPull, RawPullState } from './api';

// Review design §3.2: reading what GitHub sends, defensively. A malformed item is skipped or refused, never trusted;
// a page it links to must be on the repository's host.

export type Json = Record<string, unknown>;

export const obj = (value: unknown): Json | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null;
export const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
export const int = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) ? value : null;
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const isSha = (value: unknown): value is string => GitShaSchema.safeParse(value).success;

const enc = encodeURIComponent;
export const repoPath = (repo: RepoRef): string => `/repos/${enc(repo.owner)}/${enc(repo.name)}`;

/** A branch as API path segments: `release/1.x` stays two segments, each encoded (an encoded `/` is refused). */
export function branchPath(branch: string): string {
  if (!isRefName(branch)) throw suiteError('INVALID_INPUT', 'Not a branch name');
  return branch.split('/').map(enc).join('/');
}

/** GitHub's ids: a non-negative integer, or a short token (security review of #296: an id is never a long string). */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const idOf = (value: unknown): string | null => {
  const id = obj(value)?.['id'];
  if (typeof id === 'number') return Number.isSafeInteger(id) && id >= 0 ? String(id) : null;
  return typeof id === 'string' && ID_PATTERN.test(id) ? id : null;
};

/** An ISO 8601 date and time as GitHub writes them (`2026-10-24T08:00:00Z`, with or without milliseconds). */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
export const isoDate = (value: unknown): string | null =>
  typeof value === 'string' && ISO_DATE.test(value) && !Number.isNaN(Date.parse(value)) ? value : null;

/** A pull request number GitHub can give; INVALID_INPUT before anything is sent otherwise. */
export function requirePullNumber(number: number): void {
  if (!PullNumberSchema.safeParse(number).success)
    throw suiteError('INVALID_INPUT', 'Not a pull request number');
}

/** A page on `host` (an html_url) of at most URL_MAX characters; anything else is no page. */
export function hostPage(value: unknown, host: string): string | null {
  const url = str(value);
  return url !== null && url.length <= URL_MAX && isHostPage(host, url, 'github') ? url : null;
}

/** IO_ERROR naming what didn't parse and who sent it: GitHub unless `host` names the code host (GitLab's client). */
export function malformed(what: string, host = 'GitHub'): never {
  throw suiteError('IO_ERROR', `${host} sent an unexpected answer for ${what}`);
}

/** A pull request on `host`, or null when GitHub sent something else. */
export function rawPull(value: unknown, host: string): RawPull | null {
  const pull = obj(value);
  const head = obj(pull?.['head']);
  const base = obj(pull?.['base']);
  const number = int(pull?.['number']);
  const title = str(pull?.['title']);
  const url = hostPage(pull?.['html_url'], host);
  const login = str(obj(pull?.['user'])?.['login']);
  const headRef = str(head?.['ref']);
  const headSha = str(head?.['sha']);
  const baseRef = str(base?.['ref']);
  const updatedAt = isoDate(pull?.['updated_at']);
  if (
    number === null ||
    number < 1 ||
    title === null ||
    url === null ||
    login === null ||
    headRef === null ||
    !isRefName(headRef) ||
    baseRef === null ||
    !isRefName(baseRef) ||
    !GitShaSchema.safeParse(headSha).success ||
    updatedAt === null
  )
    return null;
  const headRepo = str(obj(head?.['repo'])?.['full_name']);
  const baseRepo = str(obj(base?.['repo'])?.['full_name']);
  return {
    number,
    title: cut(title, PULL_TITLE_MAX),
    url,
    author: { login, association: str(pull?.['author_association']) ?? 'NONE' },
    headRef,
    headSha: headSha!,
    baseRef,
    // A fork's head repository has another name; a deleted fork has none.
    fork: headRepo === null || headRepo !== baseRepo,
    draft: pull?.['draft'] === true,
    updatedAt,
  };
}

/** What a post created on `host`: its id, and its page when it has one there. */
export function posted(answer: unknown, what: string, host: string): PostedItem {
  const id = idOf(answer);
  if (id === null) malformed(what);
  return { id, url: hostPage(obj(answer)?.['html_url'], host) };
}

/**
 * A pull request's state as GitHub reports it. An open one's `merge_commit_sha` is GitHub's test merge, so only a
 * merged one has a merge commit.
 */
export function pullState(value: unknown): RawPullState {
  const pull = obj(value);
  const merged = pull?.['merged'] === true || str(pull?.['merged_at']) !== null;
  const mergeSha = pull?.['merge_commit_sha'];
  return {
    state: pull?.['state'] === 'closed' || merged ? 'closed' : 'open',
    merged,
    mergeSha: merged && isSha(mergeSha) ? mergeSha : null,
  };
}
