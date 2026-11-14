import {
  REVIEW_IMAGE_STATUS_CONTEXT,
  SiteImageDigestSchema,
  SiteImageReferenceSchema,
  type ReviewSessionImage,
} from '@suite/contracts';

import { requireHost, type ReviewDeps } from './deps';
import type { Sessions } from './sessions';

// The image CI built from a session's tested commit (review Phase 3 plan §3.5; 2.74.0, WP 14.19): the newest
// successful `preview-image` commit status, offered only when it passes every check. Its description must be
// `<registry>/<path>@sha256:<64 hex>` and nothing else; the registry must be the code host's (`ghcr.io` for
// github.com, `registry.gitlab.com` for gitlab.com, else the host itself or `registry.<host>`); and whoever set it must
// be the CI's bot or a writer of the repository. Otherwise the answer says why, and offers no image.

/** A commit status as a provider reports it: its creator's login, null when the host doesn't say. */
export interface ImageStatus {
  context: string;
  state: string;
  description: string | null;
  creator: string | null;
  at: string;
}

/** The bots that set a status for the CI itself. */
const CI_BOTS = new Set(['github-actions[bot]']);
const REGISTRIES: Readonly<Record<string, string>> = {
  'github.com': 'ghcr.io',
  'gitlab.com': 'registry.gitlab.com',
};
const DESCRIPTION = /^(\S+)@(sha256:[0-9a-f]{64})$/;

/** Whether the reference's registry is the code host's own. */
export function registryAllowed(reference: string, codeHost: string): boolean {
  const registry = (reference.split('/')[0] ?? '').replace(/:\d+$/, '').toLowerCase();
  const host = codeHost.toLowerCase();
  const own = REGISTRIES[host];
  return own !== undefined ? registry === own : registry === host || registry === `registry.${host}`;
}

/** `<registry>/<path>@sha256:<hex>` as a reference and a digest; null for anything else. */
function parse(description: string | null): { reference: string; digest: string } | null {
  const found = DESCRIPTION.exec(description?.trim() ?? '');
  if (!found) return null;
  const [, reference = '', digest = ''] = found;
  return SiteImageReferenceSchema.safeParse(reference).success &&
    SiteImageDigestSchema.safeParse(digest).success
    ? { reference, digest }
    : null;
}

/**
 * The tested commit's image: `statuses` newest first, as the providers list them; `isWriter` asks the code host whether
 * a login may write to the repository.
 */
export async function imageOf(
  sha: string,
  statuses: readonly ImageStatus[],
  codeHost: string,
  isWriter: (login: string) => Promise<boolean>,
): Promise<ReviewSessionImage> {
  const none = (problem: NonNullable<ReviewSessionImage['problem']>): ReviewSessionImage => ({
    sha,
    image: null,
    problem,
  });
  const status = statuses.find((s) => s.context === REVIEW_IMAGE_STATUS_CONTEXT && s.state === 'success');
  if (!status) return none('notBuilt');
  const image = parse(status.description);
  if (!image) return none('unreadable');
  if (!registryAllowed(image.reference, codeHost)) return none('registryNotAllowed');
  const builder = status.creator;
  if (builder === null || !(CI_BOTS.has(builder) || (await isWriter(builder))))
    return none('builderNotTrusted');
  return { sha, image: { ...image, builtBy: builder, at: status.at }, problem: null };
}

export interface Images {
  forSession(sessionId: string, signal: AbortSignal): Promise<ReviewSessionImage>;
}

/** review.images.forSession: the tested commit's statuses, read through the session's own host and account. */
export function createImages(deps: ReviewDeps, sessions: Pick<Sessions, 'live'>): Images {
  return {
    async forSession(sessionId, signal) {
      const row = sessions.live(sessionId);
      const { account, api } = requireHost(deps, row.repository.host);
      const statuses = await api.statuses(account.id, row.repository, row.testedSha, signal);
      return imageOf(
        row.testedSha,
        statuses.map((status) => ({ ...status, at: status.createdAt })),
        row.repository.host,
        (login) => api.canWrite(account.id, row.repository, login, signal),
      );
    },
  };
}
