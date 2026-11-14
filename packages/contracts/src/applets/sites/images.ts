import { z } from 'zod';

// Image sites (review Phase 3 plan §3.5; brief 2026-11-14, B5; 2.71.0): a pull request's image, which the team's CI
// built and recorded on its head commit, run locally so a designer or QA can try the change with no staging and no
// checkout. `review` hands it over through `sites.runImage`; `sites` shows a plan and runs nothing on arrival.
//
// - **By digest only.** The image is `<registry host>/<path>@sha256:<64 hex>`: never a tag, which can move under the
//   approval. The registry host has a dot (or a port), so nothing falls back to Docker Hub.
// - **The user's runtime pulls.** Docker or Podman, as Compose services are, with the runtime's own login for a private
//   image: {brand} holds no registry credential. The plan names the registry host, which the Network ledger notes.
// - **The container contract** (the workflow template documents it): one HTTP port (the project file's
//   `sites.image.port`, default 8080), published on 127.0.0.1 only; APP_ENV set to a non-production value by the run;
//   migrations and seeding at the image's own start; its database the image's own, in a volume of its own. No host
//   mounts, no developer .env, no host network.
// - **Untrusted by default,** like a fork's run: no secret goes in (only the project file's non-secret
//   `sites.image.env`), and every run is approved after its plan at the `execute` class, at least `confirm` wherever
//   the rung would allow it. The digest is part of the plan's hash.
// - **The record:** the site's `image` (reference, digest, when it was pulled). A plan for the same pull request's
//   image site at a new digest replaces the container (`replaces`); `sites.remove` removes the container and its
//   volume.

/** The digest an image is pulled by: `sha256:` and 64 lowercase hex. */
export const SITE_IMAGE_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
/** A path component, as the OCI distribution spec has it. */
const COMPONENT = '[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*';
/**
 * `<registry host>[:port]/<path>`, with no tag and no digest: the host has a dot or a port, so the runtime never reads
 * the first component as a Docker Hub namespace.
 */
export const SITE_IMAGE_REFERENCE_PATTERN = new RegExp(
  `^(?:${LABEL}(?:\\.${LABEL})+(?::[0-9]{1,5})?|${LABEL}:[0-9]{1,5})(?:/${COMPONENT}){1,10}$`,
);

/** The container's HTTP port when the project file names none. */
export const SITE_IMAGE_PORT_DEFAULT = 8080;
/** The keys the run sets itself, which the project file's `sites.image.env` can't. */
export const IMAGE_RUN_ENV_KEYS: readonly string[] = ['APP_ENV'];

/** A site's image (2.71.0): what it runs, and when the runtime pulled it (null before the pull ends). */
export interface SiteImage {
  reference: string;
  digest: string;
  pulledAt: string | null;
  pullRequest: number | null;
}

export const SiteImageReferenceSchema = z.string().max(255).regex(SITE_IMAGE_REFERENCE_PATTERN);
export const SiteImageDigestSchema = z.string().regex(SITE_IMAGE_DIGEST_PATTERN);

/** A health path: absolute, one line, no space, no scheme or host. */
export const SiteImageHealthPathSchema = z
  .string()
  .max(256)
  .regex(/^\/[!-~]*$/)
  .refine((path) => !path.startsWith('//'), 'A path, not a host');

export const SiteImageSchema = z.strictObject({
  reference: SiteImageReferenceSchema,
  digest: SiteImageDigestSchema,
  pulledAt: z.string().max(64).nullable(),
  pullRequest: z.number().int().positive().nullable(),
});
