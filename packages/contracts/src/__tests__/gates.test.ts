import { describe, expect, it } from 'vitest';

import {
  ApprovalRequestSchema,
  RELEASE_GATE_STATES,
  ReleaseGateRequestSchema,
  ReleaseGateResultSchema,
  RUNG_SOURCES,
  type ReleaseGateResult,
} from '../index';

// Review design §3.10 and RV8, deploy Phase 2 plan §3.10: the release-gate seam that WP 14.12 fills and deploy's WP
// 15.8 enforces. The shapes land now, so both are additive.

const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

const result: ReleaseGateResult = {
  gate: 'review',
  mode: 'required',
  state: 'approved',
  summary: 'QA: approved by @ana on 3f2a1c0, 2 h ago',
  link: 'suite://review.approvalFor?project=shop&payload=%7B%7D',
  data: { pullRequest: 128, checkRun: 77 },
};

describe('release gates', () => {
  it('takes each mode and state of review’s §3.10', () => {
    expect(RELEASE_GATE_STATES).toEqual([
      'approved',
      'changesRequested',
      'pending',
      'stale',
      'none',
      'unknown',
    ]);
    for (const mode of ['advisory', 'required'])
      for (const state of RELEASE_GATE_STATES)
        expect(ok(ReleaseGateResultSchema, { ...result, mode, state }), `${mode} ${state}`).toBe(true);
    expect(ok(ReleaseGateResultSchema, { ...result, mode: 'off' })).toBe(false);
    expect(ok(ReleaseGateResultSchema, { ...result, link: null })).toBe(true);
  });

  it('keeps a result’s summary to one line and its data small and free of secrets', () => {
    expect(ok(ReleaseGateResultSchema, { ...result, summary: 'a\nb' })).toBe(false);
    expect(ok(ReleaseGateResultSchema, { ...result, summary: '' })).toBe(false);
    expect(ok(ReleaseGateResultSchema, { ...result, data: { note: 'x'.repeat(4096) } })).toBe(false);
    expect(ok(ReleaseGateResultSchema, { ...result, data: { nested: { token: 'x' } } })).toBe(false);
    expect(ok(ReleaseGateResultSchema, { ...result, gate: 'Review Gate' })).toBe(false);
  });

  it('asks about a commit or a branch, never both', () => {
    const request = { projectId: 'p1', environmentKey: 'production' };
    expect(
      ok(ReleaseGateRequestSchema, { ...request, ref: { sha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2' } }),
    ).toBe(true);
    expect(ok(ReleaseGateRequestSchema, { ...request, ref: { branch: 'main' } })).toBe(true);
    expect(ok(ReleaseGateRequestSchema, { ...request, ref: { branch: 'main', sha: 'a'.repeat(40) } })).toBe(
      false,
    );
    expect(ok(ReleaseGateRequestSchema, { ...request, ref: { branch: '--upload-pack=x' } })).toBe(false);
    expect(ok(ReleaseGateRequestSchema, { ...request, ref: { sha: 'HEAD' } })).toBe(false);
  });

  it('may name the commit live on the environment, or say it is unknown (review Phase 3 plan §3.4)', () => {
    const request = { projectId: 'p1', environmentKey: 'production', ref: { sha: 'b'.repeat(40) } };
    expect(ok(ReleaseGateRequestSchema, { ...request, since: { sha: 'a'.repeat(40) } })).toBe(true);
    expect(ok(ReleaseGateRequestSchema, { ...request, since: null })).toBe(true);
    expect(ok(ReleaseGateRequestSchema, request)).toBe(true);
    expect(ok(ReleaseGateRequestSchema, { ...request, since: { sha: 'main' } })).toBe(false);
    expect(ok(ReleaseGateRequestSchema, { ...request, since: { branch: 'main' } })).toBe(false);
  });

  it('adds the gate rung source, and an approval floor that names the gate as what raised it', () => {
    expect(RUNG_SOURCES).toContain('gate');
    const approval = {
      applet: 'deploy',
      riskClass: 'deploy',
      target: 'web-1:/var/www/shop',
      context: { projectId: 'p1', environmentKey: 'production' },
      summary: 'deploy main@a1b2c3d',
      atLeast: 'typed',
    };
    expect(ok(ApprovalRequestSchema, { ...approval, atLeastFrom: 'gate' })).toBe(true);
    expect(ok(ApprovalRequestSchema, { ...approval, atLeastFrom: 'team' })).toBe(false);
  });
});
