import { z } from 'zod';

import {
  ACCOUNT_HOST_PATTERN,
  AccountHostSchema,
  DEFAULT_ACCOUNT_HOST,
  DEFAULT_GITLAB_HOST,
  type AccountKind,
} from '#contracts/accounts';
import { isRefName } from '#contracts/git';

// Review design §2.1 item 3 and §3.3: a repository on a code host, the commits and refs of its pull requests, and the
// text forms a user types or a Project's git remote holds. Every part ends up in an API path, so each is checked.

export interface RepoRef {
  host: string;
  owner: string;
  name: string;
}

/** A user or organisation: letters, digits, '-', '_' and '.', starting with a letter or digit. */
export const REPO_OWNER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
export const REPO_NAMESPACE_MAX = 255;
/**
 * Review Phase 3 plan §6.2: an owner may be a GitLab namespace, one to 20 groups of the owner pattern joined by
 * '/', at most REPO_NAMESPACE_MAX characters. Each group starts with a letter or digit, so none is '.' or '..'. A
 * GitHub owner is the one-group case.
 */
export const REPO_NAMESPACE_PATTERN =
  /^(?=.{1,255}$)[A-Za-z0-9][A-Za-z0-9_.-]{0,99}(?:\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}){0,19}$/;
/** A repository name: letters, digits, '-', '_' and '.', but never '.' or '..' alone. */
export const REPO_NAME_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;

export const RepoRefSchema = z.object({
  host: AccountHostSchema,
  owner: z.string().regex(REPO_NAMESPACE_PATTERN),
  name: z.string().regex(REPO_NAME_PATTERN),
});

/** A full commit id: SHA-1, or SHA-256 for repositories that use it. */
export const GitShaSchema = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);

/** A branch name as a code host reports it, by git's check-ref-format rules (isRefName). */
export const GitRefNameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(isRefName, { message: 'Not a branch name' });

export const PullNumberSchema = z.number().int().min(1).max(1_000_000_000);

/** review.repositories.list answers at most this many, with `truncated` when the installations reach more. */
export const REPOSITORIES_LIST_MAX = 1_000;

/** `owner/name` as people write it. */
export const repoSlug = (repository: Pick<RepoRef, 'owner' | 'name'>): string =>
  `${repository.owner}/${repository.name}`;

const valid = (host: string, owner: string, name: string): RepoRef | null => {
  const repository = { host: host.toLowerCase(), owner, name: name.replace(/\.git$/, '') };
  return RepoRefSchema.safeParse(repository).success ? repository : null;
};

/**
 * Which kind of code host `host` is, for reading its paths: gitlab.com is GitLab, any other host GitHub unless the
 * caller knows better (from its accounts: a self-managed GitLab).
 */
export const defaultKindOf = (host: string): AccountKind =>
  host.toLowerCase() === DEFAULT_GITLAB_HOST ? 'gitlab' : 'github';

/**
 * A repository from a host and its path, with an optional `.git` and `/`: `owner/name` on GitHub, exactly; `group/
 * sub/name`, one or more groups deep, on GitLab.
 */
const fromPath = (host: string, path: string, kind: AccountKind): RepoRef | null => {
  const parts = path.replace(/\/+$/, '').split('/');
  if (parts.length < 2 || (kind === 'github' && parts.length !== 2)) return null;
  return valid(host, parts.slice(0, -1).join('/'), parts.at(-1)!);
};

/**
 * A repository from what a user typed or a git remote: `owner/name`, `host/owner/name`, an `https://` URL (any page
 * of the repository), `git@host:owner/name.git` or `ssh://git@host[:port]/owner/name.git`. Null when it is none.
 *
 * Review Phase 3 plan §6.2: GitLab's projects live in nested groups. On a GitLab host (`kindOf`), a URL names the
 * project before its `/-/` (`…/storefront/-/merge_requests/12`), else its whole path; on a GitHub host a web URL names
 * its first two segments, as GitHub's pages do, and every other form exactly two. A clone URL (`.git`, or ssh), a
 * remote and `host/…` text name their whole path.
 */
export function parseRepoText(
  text: string,
  defaultHost: string = DEFAULT_ACCOUNT_HOST,
  kindOf: (host: string) => AccountKind = defaultKindOf,
): RepoRef | null {
  const value = text.trim();
  const scp = /^[\w.-]+@([^:/\s]+):([^\s]+)$/.exec(value);
  if (scp) return fromPath(scp[1]!, scp[2]!, kindOf(scp[1]!));
  const url = /^(https?|ssh|git\+ssh):\/\/(?:[^@/\s]+@)?([^:/\s]+)(?::\d+)?\/([^\s?#]+)/.exec(value);
  if (url) {
    const [, scheme, host, path] = url as unknown as [string, string, string, string];
    const kind = kindOf(host);
    const project = path.indexOf('/-/');
    if (project !== -1) return fromPath(host, path.slice(0, project), 'gitlab');
    if (kind === 'gitlab' || scheme.includes('ssh') || /\.git\/?$/.test(path))
      return fromPath(host, path, kind);
    return fromPath(host, path.split('/').slice(0, 2).join('/'), kind);
  }
  const parts = value.split('/');
  if (parts.length === 2) return valid(defaultHost, parts[0]!, parts[1]!);
  if (parts.length >= 3 && ACCOUNT_HOST_PATTERN.test(parts[0]!.toLowerCase()))
    return fromPath(parts[0]!, parts.slice(1).join('/'), kindOf(parts[0]!));
  return null;
}

/**
 * A pull request from what a user typed or a hand-off carries (`review.testPullRequest { pr }`): its URL,
 * `owner/name#128`, `#128` or `128`. `repository` is null when the text names only the number. Review Phase 3 plan
 * §6.2: a GitLab merge request's URL (`…/-/merge_requests/12`) or reference (`group/project!12`) too.
 */
export function parsePullText(
  text: string,
  defaultHost: string = DEFAULT_ACCOUNT_HOST,
  kindOf: (host: string) => AccountKind = defaultKindOf,
): { repository: RepoRef | null; number: number } | null {
  const value = text.trim();
  const number = (digits: string) => {
    const parsed = PullNumberSchema.safeParse(Number(digits));
    return parsed.success ? parsed.data : null;
  };
  const bare = /^#?(\d+)$/.exec(value);
  if (bare) {
    const n = number(bare[1]!);
    return n === null ? null : { repository: null, number: n };
  }
  const answer = (repository: RepoRef | null, digits: string) => {
    const n = number(digits);
    return repository === null || n === null ? null : { repository, number: n };
  };
  const merge = /^https:\/\/([^/\s]+)\/([^\s?#]+?)\/-\/merge_requests\/(\d+)(?:[/?#]\S*)?$/.exec(value);
  if (merge) return answer(fromPath(merge[1]!, merge[2]!, 'gitlab'), merge[3]!);
  const pull = /^https:\/\/([^/\s]+)\/([^/\s]+\/[^/\s]+)\/pulls?\/(\d+)(?:[/?#]\S*)?$/.exec(value);
  if (pull) return answer(fromPath(pull[1]!, pull[2]!, 'github'), pull[3]!);
  const short = /^([^#!\s]+)[#!](\d+)$/.exec(value);
  if (short) return answer(parseRepoText(short[1]!, defaultHost, kindOf), short[2]!);
  return null;
}
