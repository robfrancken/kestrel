import { z } from 'zod';

import { SecretKeySchema, type SecretKey } from './connections';

// Spec 02 §2.12. The core sends a prompt to the window whose request triggered it. An unanswered prompt times out
// after 5 minutes, and the waiting operation fails with PROMPT_CANCELLED.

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
      connectionId: string;
      secret: SecretKey;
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
    };

export type PromptResponse =
  | { kind: 'hostKey'; decision: 'acceptOnce' | 'acceptAndSave' | 'reject' }
  | { kind: 'secret'; value: string | null; remember: boolean } // value null = cancel
  | { kind: 'keyboardInteractive'; answers: string[] | null }; // null = cancel

/** How long the core waits for an answer before failing with PROMPT_CANCELLED. */
export const PROMPT_TIMEOUT_MS = 5 * 60 * 1000;

export const PromptRequestSchema = z.discriminatedUnion('kind', [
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
    connectionId: z.string(),
    secret: SecretKeySchema,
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
]);

export const PromptResponseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('hostKey'), decision: z.enum(['acceptOnce', 'acceptAndSave', 'reject']) }),
  z.object({ kind: z.literal('secret'), value: z.string().nullable(), remember: z.boolean() }),
  z.object({ kind: z.literal('keyboardInteractive'), answers: z.array(z.string()).nullable() }),
]);
