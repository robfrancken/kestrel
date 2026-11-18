import { z } from 'zod';

import { isRefName } from './git';
import { EnvironmentKeySchema, secretKeyPaths } from './projects';
import { ItemLinkSchema } from './protection';

// Review design §3.10 and RV8: the shared release-gate registry's request and result. WP 14.12 builds the registry
// (`packages/core/src/gates/`) and `review`'s provider; deploy's WP 15.8 calls it before a deploy is approved. The
// shapes land in deploy's Phase 2 contract (deploy Phase 2 plan §3.10), so both are additive.

/** `advisory` only informs; an unmet `required` gate raises deploy's rung to `typed` and asks for a reason. */
export const RELEASE_GATE_MODES = ['advisory', 'required'] as const;
export type ReleaseGateMode = (typeof RELEASE_GATE_MODES)[number];

/** `unknown`: not signed in, the host unreachable or rate-limited, or the provider timed out. */
export const RELEASE_GATE_STATES = [
  'approved',
  'changesRequested',
  'pending',
  'stale',
  'none',
  'unknown',
] as const;
export type ReleaseGateState = (typeof RELEASE_GATE_STATES)[number];

export interface ReleaseGateRequest {
  projectId: string;
  environmentKey: string;
  ref: { sha: string } | { branch: string };
  /**
   * Review Phase 3 plan §3.4: the commit live on the environment, so a provider checks every pull request merged
   * since; null when deploy can't say (a first deploy, a history it can't read, Servers that disagree). Absent: only
   * the deployed commit is asked about.
   */
  since?: { sha: string } | null;
}

/**
 * One provider's answer. `gate` names the provider (`review`); `summary` is one line ("QA: approved by @ana on
 * 3f2a1c0, 2 h ago"); `link` opens it (a deep link, never a payload); `data` is at most RELEASE_GATE_DATA_MAX_BYTES of
 * JSON with no secret-looking key, recorded in the deploy's timeline.
 */
export interface ReleaseGateResult {
  gate: string;
  mode: ReleaseGateMode;
  state: ReleaseGateState;
  summary: string;
  link: string | null;
  data: Record<string, unknown>;
}

export const RELEASE_GATE_DATA_MAX_BYTES = 4096;

export const ReleaseGateModeSchema = z.enum(RELEASE_GATE_MODES);
export const ReleaseGateStateSchema = z.enum(RELEASE_GATE_STATES);

const sha = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);

export const ReleaseGateRequestSchema = z.object({
  projectId: z.string().min(1).max(256),
  environmentKey: EnvironmentKeySchema,
  ref: z.union([
    z.strictObject({ sha }),
    z.strictObject({ branch: z.string().min(1).max(255).refine(isRefName, 'Not a git branch') }),
  ]),
  since: z.strictObject({ sha }).nullable().optional(),
});

export const ReleaseGateResultSchema = z.object({
  gate: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  mode: ReleaseGateModeSchema,
  state: ReleaseGateStateSchema,
  summary: z
    .string()
    .min(1)
    .max(500)
    .regex(/^[^\r\n]*$/, 'One line'),
  link: ItemLinkSchema.nullable(),
  data: z.record(z.string(), z.unknown()).superRefine((data, ctx) => {
    if (new TextEncoder().encode(JSON.stringify(data)).length > RELEASE_GATE_DATA_MAX_BYTES)
      ctx.addIssue({
        code: 'custom',
        message: `Gate data is over ${RELEASE_GATE_DATA_MAX_BYTES} bytes`,
        path: [],
      });
    for (const path of secretKeyPaths(data))
      ctx.addIssue({ code: 'custom', message: 'Gate data may not hold secret-looking keys', path });
  }),
});
