import { HandoffEnvelopeSchema, handoffSpec, suiteError } from '@suite/contracts';

import type { CommandDefinition } from '../shell/types';

// Hand-offs bound to the catalogue (suite principles §5.1, F4): a command whose id is in HANDOFF_CATALOGUE declares a
// hand-off, describes itself for the link sheet when it is on the link allowlist, and runs only with an envelope that
// fits its payload schema. Commands outside the catalogue are unchanged.

/** Throws INTERNAL when a catalogue command is registered without what links and menus need. */
export function checkHandoffCommand(command: CommandDefinition<unknown>, owner: string): void {
  const spec = handoffSpec(command.id);
  if (spec === null) return;
  if (!command.handoff)
    throw suiteError(
      'INTERNAL',
      `"${command.id}" in "${owner}" is a catalogue hand-off but declares no handoff`,
    );
  if (spec.link && !command.handoff.describe)
    throw suiteError(
      'INTERNAL',
      `"${command.id}" in "${owner}" opens from links but has no handoff.describe`,
    );
}

/**
 * A catalogue command's arguments, parsed against its envelope (strict: nothing else is allowed); no arguments is an
 * empty envelope. INVALID_INPUT names where the arguments went wrong, never their values. Other commands' arguments
 * pass through.
 */
export function handoffArgs(commandId: string, args: unknown): unknown {
  const spec = handoffSpec(commandId);
  if (spec === null) return args;
  const parsed = HandoffEnvelopeSchema(spec.payload).safeParse(args ?? { payload: {} });
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? 'arguments' : issue.path.join('.');
  throw suiteError('INVALID_INPUT', `${commandId}: ${where}: ${issue?.message ?? 'invalid'}`);
}
