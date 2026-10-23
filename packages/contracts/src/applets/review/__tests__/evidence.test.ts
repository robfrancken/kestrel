import { describe, expect, it } from 'vitest';

import { CORE_METHODS } from '#contracts/methods';
import {
  EVIDENCE_MAX_BYTES,
  EVIDENCE_MAX_PIXELS,
  EVIDENCE_MAX_SIDE,
  EVIDENCE_MIMES,
  EVIDENCE_PER_SESSION_MAX,
  EVIDENCE_REASONS,
  EVIDENCE_TOTAL_MAX_BYTES,
  ReviewEvidenceSchema,
} from '../index';

// Review Phase 2 plan §3.4 and §6.3: screenshots per step, kept locally. The bytes travel as base64; the core decides
// their type from the bytes, so the contract only bounds them.

const params = (name: keyof typeof CORE_METHODS) => CORE_METHODS[name].params;
const sha = 'a'.repeat(40);
const evidence = {
  id: 'e1',
  sessionId: 's1',
  stepId: 'refunds',
  mime: 'image/png',
  bytes: 412_000,
  width: 1440,
  height: 900,
  sha,
  createdAt: '2026-10-24T10:00:00.000Z',
};

describe('evidence (review Phase 2 plan §3.4)', () => {
  it('names its limits', () => {
    expect(EVIDENCE_MIMES).toEqual(['image/png', 'image/jpeg', 'image/webp']);
    expect(EVIDENCE_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(EVIDENCE_PER_SESSION_MAX).toBe(50);
    expect(EVIDENCE_TOTAL_MAX_BYTES).toBe(2 * 1024 * 1024 * 1024);
    expect(EVIDENCE_MAX_SIDE).toBe(16_384);
    expect(EVIDENCE_MAX_PIXELS).toBe(40_000_000);
    expect(EVIDENCE_REASONS).toEqual([
      'unsupportedImage',
      'tooLarge',
      'tooManyPixels',
      'tooMany',
      'storageFull',
    ]);
  });

  it('describes a stored image by the type the core found, its size and the commit it was taken on', () => {
    expect(ReviewEvidenceSchema.parse(evidence)).toEqual(evidence);
    for (const bad of [
      { mime: 'image/svg+xml' },
      { mime: 'image/gif' },
      { bytes: EVIDENCE_MAX_BYTES + 1 },
      { width: EVIDENCE_MAX_SIDE + 1 },
      { height: 0 },
      { sha: 'main' },
      { stepId: 'Not An Id' },
    ])
      expect(ReviewEvidenceSchema.safeParse({ ...evidence, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
  });

  it('takes base64 bytes up to the size cap, for a step of a session', () => {
    const add = params('review.evidence.add');
    expect(add.safeParse({ sessionId: 's1', stepId: 'refunds', data: 'iVBORw0KGgo=' }).success).toBe(true);
    expect(add.safeParse({ sessionId: 's1', stepId: 'refunds', data: '' }).success).toBe(false);
    expect(add.safeParse({ sessionId: 's1', stepId: 'refunds', data: 'not base64!' }).success).toBe(false);
    const limit = 4 * Math.ceil(EVIDENCE_MAX_BYTES / 3);
    expect(add.safeParse({ sessionId: 's1', stepId: 'refunds', data: 'A'.repeat(limit) }).success).toBe(true);
    expect(add.safeParse({ sessionId: 's1', stepId: 'refunds', data: 'A'.repeat(limit + 4) }).success).toBe(
      false,
    );
    // No file name and no MIME type from the renderer: both come from the core.
    expect(
      add.safeParse({ sessionId: 's1', stepId: 'refunds', data: 'iVBORw0KGgo=', mime: 'image/png' }).success,
    ).toBe(false);
    expect(add.safeParse({ sessionId: 's1', stepId: 'Bad Id', data: 'iVBORw0KGgo=' }).success).toBe(false);
  });

  it('exports only to an absolute local folder, which the core checks against a folder grant', () => {
    const exportTo = params('review.evidence.export');
    expect(exportTo.safeParse({ sessionId: 's1', path: '/Users/ana/Desktop' }).success).toBe(true);
    expect(exportTo.safeParse({ sessionId: 's1', path: 'C:\\Users\\ana\\Desktop' }).success).toBe(true);
    expect(exportTo.safeParse({ sessionId: 's1', path: 'Desktop' }).success).toBe(false);
    expect(exportTo.safeParse({ sessionId: 's1', path: `/${'x'.repeat(5000)}` }).success).toBe(false);
    const result = CORE_METHODS['review.evidence.export'].result;
    expect(result.safeParse({ folder: '/Users/ana/Desktop/acme-shop-128-3f2a1c0', files: 3 }).success).toBe(
      true,
    );
  });

  it('lists at most a session’s worth, and returns one image with its bytes', () => {
    const list = CORE_METHODS['review.evidence.list'].result;
    expect(list.safeParse(Array(EVIDENCE_PER_SESSION_MAX).fill(evidence)).success).toBe(true);
    expect(list.safeParse(Array(EVIDENCE_PER_SESSION_MAX + 1).fill(evidence)).success).toBe(false);
    const get = CORE_METHODS['review.evidence.get'].result;
    expect(get.safeParse({ evidence, data: 'iVBORw0KGgo=' }).success).toBe(true);
    expect(params('review.evidence.get').safeParse({ evidenceId: 'e1' }).success).toBe(true);
    expect(params('review.evidence.remove').safeParse({ evidenceId: 'e1' }).success).toBe(true);
  });
});
