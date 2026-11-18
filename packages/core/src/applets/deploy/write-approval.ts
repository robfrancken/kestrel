import { createHash } from 'node:crypto';

import type { Protection } from '#core/runtime/protection';
import type { OriginPort } from '#core/services';

// The `write` rung of a deploy action that changes a Server outside a deploy run (deploy applet design §3.6; deploy
// Phase 2 plan §4.3): breaking a lock, the `.env` keys, the deploy key and trusting the git host. The context is the
// Project environment, so team floors apply. The preview hash binds the approval to `payload`, which stays in core
// memory and never holds a secret's value (the `.env` editor passes each value's own hash).

export interface WriteApproval {
  /** `<server name>:<path>`: what the prompt names. */
  target: string;
  context: { projectId: string; environmentKey: string };
  summary: string;
  payload: unknown;
}

export async function approveWrite(
  protection: Pick<Protection, 'registerPreview' | 'requireApproval'>,
  approval: WriteApproval,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<void> {
  const { target, context, summary } = approval;
  const previewHash = createHash('sha256')
    .update(JSON.stringify({ applet: 'deploy', target, payload: approval.payload }), 'utf8')
    .digest('hex');
  protection.registerPreview({ applet: 'deploy', riskClass: 'write', target, payloadHash: previewHash, summary });
  await protection.requireApproval(
    { applet: 'deploy', riskClass: 'write', target, context, previewHash, summary },
    origin,
    signal,
  );
}
