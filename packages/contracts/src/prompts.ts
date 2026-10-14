import { z } from 'zod';

import { AppletIdSchema } from './applets';
import { EnvironmentTagSchema, SecretKeySchema, type EnvironmentTag, type SecretKey } from './connections';
import {
  RiskClassSchema,
  RungSourceSchema,
  TeamOriginSchema,
  type RiskClass,
  type RungSource,
  type TeamOrigin,
} from './protection';
import { ServerSecretKeySchema, type ServerSecretKey } from './servers';

// Spec 02 §2.12. The core sends a prompt to the window whose request triggered it. An unanswered prompt times out
// after 5 minutes, and the waiting operation fails with PROMPT_CANCELLED. Suite integration design §3.5 adds Server
// secrets to the `secret` kind, and §4.3 adds the `confirm` kind for environment protection. Suite principles §4.4
// adds the ladder's fields to `confirm` (all optional: a prompt without them is a plain confirm).

export type PromptRequest =
  | {
      promptId: string;
      kind: 'hostKey';
      connectionId: string | null;
      hop: number;
      host: string;
      port: number;
      keyType: string;
      fingerprintSha256: string;
    }
  | {
      promptId: string;
      kind: 'secret';
      // Exactly one of connectionId and serverId is set.
      connectionId: string | null;
      serverId: string | null;
      secret: SecretKey | ServerSecretKey;
      label: string;
      canRemember: boolean;
    }
  | {
      promptId: string;
      kind: 'keyboardInteractive';
      connectionId: string | null;
      hop: number;
      name: string;
      instructions: string;
      prompts: { prompt: string; echo: boolean }[];
    }
  | {
      promptId: string;
      kind: 'confirm';
      applet: string;
      action: string;
      target: string;
      environment: { name: string; tag: EnvironmentTag };
      // beyond spec §9 (suite principles §4.4): the ladder's fields, so one dialog serves every applet.
      riskClass?: RiskClass;
      rung?: 'confirm' | 'typed'; // absent: confirm
      rungSource?: RungSource;
      team?: TeamOrigin; // when rungSource is 'team'
      summary?: string; // ≤ 4,000 chars, shown as plain preformatted text
      typed?: { expected: string }; // present exactly when rung is 'typed'
      preview?: { summary: string; registeredAt: string };
    };

export type PromptResponse =
  | { kind: 'hostKey'; decision: 'acceptOnce' | 'acceptAndSave' | 'reject' }
  | { kind: 'secret'; value: string | null; remember: boolean } // value null = cancel
  | { kind: 'keyboardInteractive'; answers: string[] | null } // null = cancel
  | { kind: 'confirm'; confirmed: boolean; typedText?: string }; // beyond spec §9: the core re-checks typedText

/** How long the core waits for an answer before failing with PROMPT_CANCELLED. */
export const PROMPT_TIMEOUT_MS = 5 * 60 * 1000;

export const PromptRequestSchema = z
  .discriminatedUnion('kind', [
    z.object({
      promptId: z.string(),
      kind: z.literal('hostKey'),
      connectionId: z.string().nullable(),
      hop: z.number().int().nonnegative(),
      host: z.string(),
      port: z.number().int(),
      keyType: z.string(),
      fingerprintSha256: z.string(),
    }),
    z.object({
      promptId: z.string(),
      kind: z.literal('secret'),
      connectionId: z.string().nullable(),
      serverId: z.string().nullable().default(null),
      secret: z.union([SecretKeySchema, ServerSecretKeySchema]),
      label: z.string(),
      canRemember: z.boolean(),
    }),
    z.object({
      promptId: z.string(),
      kind: z.literal('keyboardInteractive'),
      connectionId: z.string().nullable(),
      hop: z.number().int().nonnegative(),
      name: z.string(),
      instructions: z.string(),
      prompts: z.array(z.object({ prompt: z.string(), echo: z.boolean() })),
    }),
    z.object({
      promptId: z.string(),
      kind: z.literal('confirm'),
      applet: AppletIdSchema,
      action: z.string(),
      target: z.string(),
      environment: z.object({ name: z.string(), tag: EnvironmentTagSchema }),
      riskClass: RiskClassSchema.optional(),
      rung: z.enum(['confirm', 'typed']).optional(),
      rungSource: RungSourceSchema.optional(),
      team: TeamOriginSchema.optional(),
      summary: z.string().max(4000).optional(),
      typed: z.object({ expected: z.string().min(1) }).optional(),
      preview: z.object({ summary: z.string(), registeredAt: z.string() }).optional(),
    }),
  ])
  .refine(
    (request) => request.kind !== 'secret' || (request.connectionId === null) !== (request.serverId === null),
    { message: 'A secret prompt names exactly one of connectionId and serverId', path: ['serverId'] },
  )
  .refine(
    (request) => request.kind !== 'confirm' || (request.typed !== undefined) === (request.rung === 'typed'),
    {
      message: 'A confirm prompt carries typed exactly when its rung is typed',
      path: ['typed'],
    },
  );

export const PromptResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hostKey'), decision: z.enum(['acceptOnce', 'acceptAndSave', 'reject']) }),
  z.object({ kind: z.literal('secret'), value: z.string().nullable(), remember: z.boolean() }),
  z.object({ kind: z.literal('keyboardInteractive'), answers: z.array(z.string()).nullable() }),
  z.object({ kind: z.literal('confirm'), confirmed: z.boolean(), typedText: z.string().optional() }),
]);
