import { ReviewSessionImageSchema } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { reviewScenario, sessionOf, shop } from './helpers';

// Review Phase 3 plan §3.5 (2.74.0) in the mock: the image CI built from a session's tested commit, from the code
// host's registry and set by the CI's bot; an odd pull request has none yet. A session can test the image as its target.

let close: (() => void) | null = null;
afterEach(() => close?.());

describe('a pull request’s image in the mock', () => {
  it('offers #128’s image by digest, from ghcr.io, built by the CI’s bot, for the tested commit', async () => {
    const ctx = reviewScenario();
    close = ctx.close;
    const session = await ctx.core.review.sessions.start({
      repository: shop,
      number: 128,
      checklist: { kind: 'builtIn' },
    });
    const answer = await ctx.core.review.images.forSession({ sessionId: session.id });
    expect(ReviewSessionImageSchema.safeParse(answer).success).toBe(true);
    expect(answer).toMatchObject({
      sha: session.testedSha,
      problem: null,
      image: { reference: 'ghcr.io/acme/shop', builtBy: 'github-actions[bot]' },
    });
    const target = {
      kind: 'image' as const,
      reference: answer.image!.reference,
      digest: answer.image!.digest,
      siteId: null,
    };
    const updated = await ctx.core.review.sessions.update({ sessionId: session.id, patch: { target } });
    expect(updated.target).toEqual(target);
  });

  it('says CI hasn’t built #131’s yet', async () => {
    const ctx = reviewScenario();
    close = ctx.close;
    const session = await sessionOf(ctx.core, 131);
    expect(await ctx.core.review.images.forSession({ sessionId: session.id })).toEqual({
      sha: session.testedSha,
      image: null,
      problem: 'notBuilt',
    });
  });
});
