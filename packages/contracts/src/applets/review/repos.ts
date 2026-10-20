import { z } from 'zod';

import { ACCOUNT_HOST_PATTERN, AccountHostSchema, DEFAULT_ACCOUNT_HOST } from '#contracts/accounts';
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
/** A repository name: letters, digits, '-', '_' and '.', but never '.' or '..' alone. */
export const REPO_NAME_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;

export const RepoRefSchema = z.object({
  host: AccountHostSchema,
  owner: z.string().regex(REPO_OWNER_PATTERN),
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
 * A repository from what a user typed or a git remote: `owner/name`, `host/owner/name`, an `https://` URL (any page
 * of the repository), `git@host:owner/name.git` or `ssh://git@host[:port]/owner/name.git`. Null when it is none.
 */
export function parseRepoText(text: string, defaultHost: string = DEFAULT_ACCOUNT_HOST): RepoRef | null {
  const value = text.trim();
  const scp = /^[\w.-]+@([^:/\s]+):([^/\s]+)\/([^/\s]+?)\/?$/.exec(value);
  if (scp) return valid(scp[1]!, scp[2]!, scp[3]!);
  const url = /^(?:https?|ssh|git\+ssh):\/\/(?:[^@/\s]+@)?([^:/\s]+)(?::\d+)?\/([^/\s]+)\/([^/\s?#]+)/.exec(
    value,
  );
  if (url) return valid(url[1]!, url[2]!, url[3]!);
  const parts = value.split('/');
  if (parts.length === 2) return valid(defaultHost, parts[0]!, parts[1]!);
  if (parts.length === 3 && ACCOUNT_HOST_PATTERN.test(parts[0]!.toLowerCase()))
    return valid(parts[0]!, parts[1]!, parts[2]!);
  return null;
}

/**
 * A pull request from what a user typed or a hand-off carries (`review.testPullRequest { pr }`): its URL,
 * `owner/name#128`, `#128` or `128`. `repository` is null when the text names only the number.
 */
export function parsePullText(
  text: string,
  defaultHost: string = DEFAULT_ACCOUNT_HOST,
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
  const url = /^(https:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+)\/pulls?\/(\d+)(?:[/?#]\S*)?$/.exec(value);
  const short = /^([^#\s]+)#(\d+)$/.exec(value);
  const match = url ?? short;
  if (!match) return null;
  const repository = parseRepoText(match[1]!, defaultHost);
  const n = number(match[2]!);
  return repository === null || n === null ? null : { repository, number: n };
}
