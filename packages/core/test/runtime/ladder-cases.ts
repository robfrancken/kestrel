import {
  DEFAULT_SAFETY_LADDER,
  PREVIEW_TTL_MS,
  RISK_CLASSES,
  RUNGS,
  type ApprovalContext,
  type ApprovalRequest,
  type PreviewRegistration,
  type PromptRequest,
  type RiskClass,
  type Rung,
} from '@suite/contracts';
import { expect } from 'vitest';

// The safety ladder's rung table (suite principles §4.4, F3 Review Focus 1), shared by the core's and the mock's
// requireApproval tests. Copied, not imported, between packages/core/test/runtime/ladder-cases.ts and
// packages/mock-core/test/ladder-cases.ts: keep the two files identical.

export type ConfirmPrompt = Extract<PromptRequest, { kind: 'confirm' }>;

export interface LadderHarness {
  /** Sets the user's own production rung for one class. */
  setRung(riskClass: RiskClass, rung: Rung): void;
  /** A Project environment: key 'live', name 'Live shop', tag production. */
  context: ApprovalContext;
  requireApproval(request: ApprovalRequest): Promise<{ approvalId: string }>;
  registerPreview(preview: PreviewRegistration): { previewId: string };
  /** Moves the fake clock on. */
  advance(ms: number): void;
  now(): Date;
  /** The confirm prompts asked so far; every one is answered yes. */
  prompts: ConfirmPrompt[];
  /** What the following answers type (undefined: none). */
  typeText(text: string | undefined): void;
}

export const HASH_A = 'a'.repeat(64);
export const HASH_B = 'b'.repeat(64);

export const LADDER_CASES = RISK_CLASSES.flatMap((riskClass) => RUNGS.map((rung) => ({ riskClass, rung })));

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error as { code: string; data?: unknown },
  );

/** One rung for one class on a Project environment: what requireApproval does, prompt by prompt. */
export async function checkRung(h: LadderHarness, riskClass: RiskClass, rung: Rung): Promise<void> {
  h.setRung(riskClass, rung);
  h.typeText('live');
  const ask = (extra: Partial<ApprovalRequest> = {}) =>
    h.requireApproval({
      applet: 'code',
      riskClass,
      target: 'web-1',
      context: h.context,
      summary: 'scratch.php on web-1',
      ...extra,
    });
  const preview = (payloadHash: string, summary = 'previewed') =>
    h.registerPreview({ applet: 'code', riskClass, target: 'web-1', payloadHash, summary });

  switch (rung) {
    case 'allow':
      await expect(ask()).resolves.toEqual({
        approvalId: expect.stringMatching(/^apr_[0-9a-f-]{36}$/) as string,
      });
      expect(h.prompts).toEqual([]);
      return;
    case 'confirm':
      await expect(ask()).resolves.toMatchObject({ approvalId: expect.any(String) as string });
      expect(h.prompts).toHaveLength(1);
      expect(h.prompts[0]).toMatchObject({
        riskClass,
        rung: 'confirm',
        rungSource: DEFAULT_SAFETY_LADDER.production[riskClass] === 'confirm' ? 'default' : 'personal',
        environment: { name: 'Live shop', tag: 'production' },
        summary: 'scratch.php on web-1',
      });
      expect(h.prompts[0]?.typed).toBeUndefined();
      return;
    case 'preview': {
      expect(await rejection(ask())).toMatchObject({
        code: 'PREVIEW_REQUIRED',
        data: { reason: 'missing', riskClass, target: 'web-1' },
      });
      expect(await rejection(ask({ previewHash: HASH_A }))).toMatchObject({ data: { reason: 'missing' } });
      preview(HASH_B);
      expect(await rejection(ask({ previewHash: HASH_A }))).toMatchObject({
        code: 'PREVIEW_REQUIRED',
        data: { reason: 'mismatch' },
      });
      // 16 minutes later.
      h.advance(PREVIEW_TTL_MS + 60 * 1000);
      expect(await rejection(ask({ previewHash: HASH_B }))).toMatchObject({ data: { reason: 'expired' } });
      preview(HASH_A, 'UPDATE orders … (3 rows)');
      expect(h.prompts).toEqual([]);
      await expect(ask({ previewHash: HASH_A })).resolves.toMatchObject({
        approvalId: expect.any(String) as string,
      });
      expect(h.prompts).toHaveLength(1);
      expect(h.prompts[0]).toMatchObject({
        rung: 'confirm',
        preview: { summary: 'UPDATE orders … (3 rows)', registeredAt: h.now().toISOString() },
      });
      // Single use: the approval consumed it.
      expect(await rejection(ask({ previewHash: HASH_A }))).toMatchObject({ data: { reason: 'missing' } });
      return;
    }
    case 'typed':
      h.typeText('Live shop');
      expect(await rejection(ask())).toMatchObject({ code: 'PROMPT_CANCELLED' });
      expect(h.prompts[0]).toMatchObject({ rung: 'typed', typed: { expected: 'live' } });
      h.typeText(undefined);
      expect(await rejection(ask())).toMatchObject({ code: 'PROMPT_CANCELLED' });
      h.typeText('  live ');
      await expect(ask()).resolves.toMatchObject({ approvalId: expect.any(String) as string });
      return;
    case 'block':
      expect(await rejection(ask())).toMatchObject({ code: 'READ_ONLY_VIOLATION' });
      expect(h.prompts).toEqual([]);
      return;
  }
}
