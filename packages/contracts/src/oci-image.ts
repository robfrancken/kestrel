import { z } from 'zod';

// An OCI image named by its registry, path and digest (2.73.0; moved here from sites' images.ts in 2.74.0, so `sites`
// and `review` share it): pulled by digest only, never a tag, which can move under an approval.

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

export const SiteImageReferenceSchema = z.string().max(255).regex(SITE_IMAGE_REFERENCE_PATTERN);
export const SiteImageDigestSchema = z.string().regex(SITE_IMAGE_DIGEST_PATTERN);
