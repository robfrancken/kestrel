import { describe, expect, it } from 'vitest';

import type { RawStatus } from '../hosting/api';
import { harness, sha, shop } from './fakes';

// Review Phase 3 plan §3.5 (2.74.0, WP 14.19): review.images.forSession reads the tested commit's statuses through the
// session's own account, and offers its `preview-image` only when the code host says its creator may write (or it is
// the CI's bot). Update at a new head drops an image target, so the new head's image is offered instead.

type H = ReturnType<typeof harness>;
const digest = `sha256:${'cd'.repeat(32)}`;
const status = (creator: string, at = '2026-11-14T10:00:00Z'): RawStatus => ({
  id: `s-${creator}`,
  context: 'preview-image',
  state: 'success',
  description: `ghcr.io/acme/shop@${digest}`,
  creator,
  createdAt: at,
});
const start = (h: H) =>
  h.service.sessions.start({ repository: shop, number: 128, checklist: { kind: 'builtIn' } }, h.signal);

describe('review.images.forSession', () => {
  it('offers the CI bot’s image of the tested commit', async () => {
    const h = harness();
    const session = await start(h);
    h.github.statusesOf.set(session.testedSha, [status('github-actions[bot]')]);
    expect(await h.service.images.forSession(session.id, h.signal)).toEqual({
      sha: session.testedSha,
      image: {
        reference: 'ghcr.io/acme/shop',
        digest,
        builtBy: 'github-actions[bot]',
        at: '2026-11-14T10:00:00Z',
      },
      problem: null,
    });
  });

  it('asks the code host whether its creator may write, and offers nothing from anyone else', async () => {
    const h = harness();
    const session = await start(h);
    h.github.statusesOf.set(session.testedSha, [status('mallory')]);
    expect((await h.service.images.forSession(session.id, h.signal)).problem).toBe('builderNotTrusted');
    h.github.writers.add('mallory');
    expect((await h.service.images.forSession(session.id, h.signal)).image?.builtBy).toBe('mallory');
  });

  it('says CI hasn’t built it when the tested commit has no preview-image status', async () => {
    const h = harness();
    const session = await start(h);
    expect(await h.service.images.forSession(session.id, h.signal)).toEqual({
      sha: session.testedSha,
      image: null,
      problem: 'notBuilt',
    });
  });

  it('drops an image target at Update, so the new head’s image is offered', async () => {
    const h = harness();
    const session = await start(h);
    h.service.sessions.update(session.id, {
      target: { kind: 'image', reference: 'ghcr.io/acme/shop', digest, siteId: null },
    });
    h.github.pullRequests.find((p) => p.number === 128)!.headSha = sha('b');
    h.github.comparisons.set(`${sha('a')}...${sha('b')}`, {
      status: 'ahead',
      aheadBy: 1,
      files: [],
      truncated: false,
    });
    const updated = await h.service.sessions.updateHead(session.id, h.signal);
    expect(updated.target).toEqual({ kind: 'none' });
  });
});
