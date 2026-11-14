import { z } from 'zod';

import { hasControl } from './text';

// Review Phase 3 plan §3.6 (WP 14.16, RV18, 2.69.0): test personas. A persona is a user the site under test seeds,
// such as an administrator or a customer. No file {brand} reads holds a password, so the team commits a login command
// in the project file's `sites` section that prints a one-time login URL for a persona; the core runs it behind the
// recipe's approval and hands the URL to main only. The URL is a credential: it never reaches a renderer, a log, the
// store or an error. A renderer sees persona ids and labels only. Shared by `sites` (the section) and `review` (the
// review window), so neither names the other's types.

/** The most personas a site lists, and how a persona's id is spelled: it fills `{persona}` in the login command. */
export const PERSONAS_MAX = 20;
export const PERSONA_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** The token the login command's argv carries, once or more, for the persona's id. */
export const PERSONA_PLACEHOLDER = '{persona}';

/** How long the login command may run, and how much it may print; past either, the login fails. */
export const PERSONA_LOGIN_TIMEOUT_MS = 30_000;
export const PERSONA_LOGIN_OUTPUT_MAX = 4 * 1024;

/**
 * `data.failure` of TOOL_FAILED (`data.reason` 'personaLogin') when the login command gives no URL: it exited non-zero,
 * ran past the timeout, printed past the cap, its first line wasn't an http(s) URL, or the URL wasn't on the site's
 * own origin. The error never carries the command's output, which may hold the URL.
 */
export const PERSONA_LOGIN_FAILURES = ['exit', 'timeout', 'tooLong', 'notUrl', 'otherOrigin'] as const;
export type PersonaLoginFailure = (typeof PERSONA_LOGIN_FAILURES)[number];

export interface Persona {
  id: string;
  label: string; // "Admin"
  detail?: string; // "Every permission, two teams"
}

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((text) => !hasControl(text), 'One line, no control characters');

export const PersonaIdSchema = z.string().regex(PERSONA_ID_PATTERN, 'Lowercase letters, digits and dashes');

export const PersonaSchema = z.object({
  id: PersonaIdSchema,
  label: oneLine(64),
  detail: oneLine(200).optional(),
});
