import { z } from 'zod';

import { suiteError, type PreConnectCommand } from '@suite/contracts';

// Database 1.x §7.1 "Use output", §7.4 rows 8–9: what a pre-connect command printed, read as the password or as user
// and password. The output is a credential: no error here ever quotes it, and zod's own messages (which can) are
// never used.

export interface OutputCredentials {
  password: string | null;
  user: string | null;
}

/** Only these keys are read; anything else in the object is ignored. A null user is none. */
const CredentialsSchema = z.object({
  password: z.string().min(1),
  user: z.string().nullish(),
  username: z.string().nullish(),
});

const LINE_END = /\r?\n/;

const outputError = (message: string, hint: string) =>
  suiteError('TOOL_FAILED', message, { hint, data: { phase: 'preConnect' } });

const printedNothing = () =>
  outputError(
    'The pre-connect command printed nothing',
    'Run the command in a terminal to check what it prints.',
  );

/** The credentials in a JSON object, at the top level or under `data` (Vault's `-format=json`); null otherwise. */
function readCredentials(stdout: string): { password: string; user: string | null } | null {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return null;
  }
  const top = CredentialsSchema.safeParse(value);
  const nested =
    top.success || typeof value !== 'object' || value === null
      ? null
      : CredentialsSchema.safeParse((value as { data?: unknown }).data);
  const parsed = top.success ? top.data : nested?.success ? nested.data : null;
  if (!parsed) return null;
  // An empty or null user is no user.
  return { password: parsed.password, user: parsed.user || parsed.username || null };
}

/**
 * The password (and user) in `stdout`: 'password' takes the first line without its ending; 'credentials' a JSON
 * object with a non-empty string `password` and an optional `user` or `username` (`user` wins; null is none), at the
 * top level or under `data`; 'none' reads nothing. Empty or unreadable output → TOOL_FAILED, never echoing it.
 */
export function parseOutput(stdout: string, mode: PreConnectCommand['output']): OutputCredentials {
  if (mode === 'none') return { password: null, user: null };
  if (mode === 'password') {
    if (stdout === '') throw printedNothing();
    const password = stdout.split(LINE_END, 1)[0]!;
    if (password === '')
      throw outputError(
        "The pre-connect command's first line is empty",
        'Use output "As the password" takes the first line the command prints.',
      );
    return { password, user: null };
  }
  if (stdout.trim() === '') throw printedNothing();
  const credentials = readCredentials(stdout);
  if (!credentials)
    throw outputError(
      "The pre-connect command's output isn't JSON with a password",
      'Use output "As user and password" takes a JSON object with a string password, and optionally user or username, at the top level or under data.',
    );
  return credentials;
}

/**
 * What to scrub from anything else the command wrote (§7.4 row 9): every non-empty line of `stdout`, as printed and
 * trimmed, and the password and user a JSON output carries (unescaped, as they would appear elsewhere).
 */
export function outputSecrets(stdout: string): string[] {
  const secrets = new Set<string>();
  for (const line of stdout.split(LINE_END))
    for (const text of [line, line.trim()]) if (text) secrets.add(text);
  const credentials = readCredentials(stdout);
  if (credentials) {
    secrets.add(credentials.password);
    if (credentials.user) secrets.add(credentials.user);
  }
  return [...secrets];
}
