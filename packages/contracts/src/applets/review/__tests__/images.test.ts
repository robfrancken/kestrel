import { describe, expect, it } from 'vitest';

import { handoffSpec } from '#contracts/handoffs';
import { REVIEW_IMAGE_STATUS_CONTEXT, ReviewSessionImageSchema } from '../images';
import { REVIEW_METHODS } from '../methods';
import { ReviewTargetSchema, SessionPatchSchema } from '../sessions';

// A pull request's image in review (review Phase 3 plan §3.5; brief 2026-11-14, B5; 2.74.0): the image CI built from
// the tested commit, read from its `preview-image` status, offered only when it passes the checks, and a session's
// target when the tester runs it as an image site. Run image hands it to sites.runImage; nothing runs on arrival.

const sha = 'a'.repeat(40);
const digest = `sha256:${'cd'.repeat(32)}`;
const image = {
  reference: 'ghcr.io/acme/shop',
  digest,
  builtBy: 'github-actions[bot]',
  at: '2026-11-14T10:00:00Z',
};

describe('the image of the tested commit', () => {
  it('is read from the preview-image status', () => {
    expect(REVIEW_IMAGE_STATUS_CONTEXT).toBe('preview-image');
  });

  it('is an image, or why there is none, never both or neither', () => {
    expect(ReviewSessionImageSchema.safeParse({ sha, image, problem: null }).success).toBe(true);
    for (const problem of ['notBuilt', 'unreadable', 'registryNotAllowed', 'builderNotTrusted'])
      expect(ReviewSessionImageSchema.safeParse({ sha, image: null, problem }).success, problem).toBe(true);
    expect(ReviewSessionImageSchema.safeParse({ sha, image: null, problem: null }).success).toBe(false);
    expect(ReviewSessionImageSchema.safeParse({ sha, image, problem: 'notBuilt' }).success).toBe(false);
  });

  it('is by digest, from a registry host, never a tag', () => {
    for (const patch of [
      { reference: 'ghcr.io/acme/shop:pr-42' },
      { reference: 'acme/shop' },
      { digest: 'latest' },
      { builtBy: '' },
    ])
      expect(
        ReviewSessionImageSchema.safeParse({ sha, image: { ...image, ...patch }, problem: null }).success,
      ).toBe(false);
  });

  it('is asked for by session, at the WP that builds it', () => {
    const forSession = REVIEW_METHODS['review.images.forSession'];
    expect(forSession.impl).toBe('14.19');
    expect(forSession.params.safeParse({ sessionId: 's1' }).success).toBe(true);
    expect(forSession.params.safeParse({ sessionId: 's1', reference: image.reference }).success).toBe(false);
  });
});

describe('an image as the session’s target', () => {
  const target = { kind: 'image', reference: image.reference, digest, siteId: null };

  it('names the image by digest, and the site once sites.runImage made it', () => {
    expect(ReviewTargetSchema.safeParse(target).success).toBe(true);
    expect(ReviewTargetSchema.safeParse({ ...target, siteId: 'site-1' }).success).toBe(true);
    expect(ReviewTargetSchema.safeParse({ ...target, digest: 'latest' }).success).toBe(false);
    expect(ReviewTargetSchema.safeParse({ ...target, reference: 'ghcr.io/acme/shop:latest' }).success).toBe(
      false,
    );
    expect(SessionPatchSchema.safeParse({ target }).success).toBe(true);
  });

  it('is offered first by a designer’s link, which still starts nothing', () => {
    const spec = handoffSpec('review.testPullRequest');
    expect(spec?.payload.safeParse({ pr: '42', target: 'image' }).success).toBe(true);
    expect(spec?.payload.safeParse({ pr: '42' }).success).toBe(true);
    expect(spec?.payload.safeParse({ pr: '42', target: 'site' }).success).toBe(false);
  });
});
