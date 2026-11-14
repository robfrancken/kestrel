import { z } from 'zod';

import { LOGIN_MAX } from '#contracts/accounts';
import { SiteImageDigestSchema, SiteImageReferenceSchema } from '#contracts/oci-image';
import { GitShaSchema } from './repos';

// A pull request's image (review Phase 3 plan §3.5; brief 2026-11-14, B5; 2.74.0): the team's CI builds an OCI image for
// each pull request head, pushes it to the repository's registry, and records it on the commit as a commit status with
// the context `preview-image`, state `success`, the description `<registry>/<path>@sha256:<64 hex>` and the package
// page as its target URL (GitLab CI does the same through its statuses API). `review` reads it for the session's
// tested commit and offers **Run image**, which hands it to `sites.runImage`: `sites` shows its plan and runs nothing
// on arrival. The gate is unchanged: it reads by commit.
//
// An image is offered only when the status passes every check: the description parses as a reference and a digest,
// the registry is the code host's (`ghcr.io` for github.com, `registry.gitlab.com` for gitlab.com, else the account's
// own host or `registry.<host>`), and its creator is a writer of the repository or the CI's own bot
// (`github-actions[bot]`). Otherwise `problem` says why, and there is no image.

/** The commit status context the team's CI records a pull request head's image under. */
export const REVIEW_IMAGE_STATUS_CONTEXT = 'preview-image';

/**
 * Why there is no image to run: `notBuilt` (no successful `preview-image` status on the tested commit yet),
 * `unreadable` (its description isn't `<registry>/<path>@sha256:<hex>`), `registryNotAllowed` (another registry than
 * the code host's), `builderNotTrusted` (set by someone who isn't a writer or the CI's bot).
 */
export const REVIEW_IMAGE_PROBLEMS = [
  'notBuilt',
  'unreadable',
  'registryNotAllowed',
  'builderNotTrusted',
] as const;
export type ReviewImageProblem = (typeof REVIEW_IMAGE_PROBLEMS)[number];

/** The image the CI built from the tested commit: what it is, who set the status (the panel names them) and when. */
export interface ReviewImage {
  reference: string;
  digest: string;
  builtBy: string;
  at: string;
}

/** review.images.forSession's answer: the tested commit, and its image or why there is none. */
export interface ReviewSessionImage {
  sha: string;
  image: ReviewImage | null;
  problem: ReviewImageProblem | null;
}

export const ReviewImageSchema = z.object({
  reference: SiteImageReferenceSchema,
  digest: SiteImageDigestSchema,
  builtBy: z.string().min(1).max(LOGIN_MAX),
  at: z.string().max(64),
});

export const ReviewSessionImageSchema = z
  .object({
    sha: GitShaSchema,
    image: ReviewImageSchema.nullable(),
    problem: z.enum(REVIEW_IMAGE_PROBLEMS).nullable(),
  })
  .refine(
    (answer) => (answer.image === null) !== (answer.problem === null),
    'An image, or why there is none',
  );
