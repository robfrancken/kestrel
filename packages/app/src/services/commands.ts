import { suiteError } from '@suite/contracts';

import { inApplet, type Registry } from '../shell/registry';
import { fuzzyMatch } from './fuzzy';
import type { CommandContext, CommandDefinition, CommandService, ContextKeys } from '../shell/types';
import { handoffArgs } from './handoffs';

export interface CommandRegistry extends CommandService {
  /**
   * Runs a command from a source. Palette, keybinding and menu runs respect `when` and the applet on screen; API
   * runs don't, and an API run of another applet's command switches to that applet first (spec 03 §7.1).
   */
  run(id: string, args: unknown, source: CommandContext['source']): Promise<unknown>;
  /** Whether the command belongs to the applet on screen (or is suite-wide or global). */
  inScope(id: string): boolean;
  /** Whether the command is in scope and its `when` passes now. */
  enabled(id: string): boolean;
  get(id: string): CommandDefinition<unknown> | undefined;
  /** Commands the palette offers right now. */
  paletteCommands(): CommandDefinition<unknown>[];
  /** Commands with a palette verb whose applet is present and whose `when` passes, in any applet (§5.4). */
  verbs(): CommandDefinition<unknown>[];
}

/** A verb that matches the palette's query. */
export interface RankedVerb {
  command: CommandDefinition<unknown>;
  phrase: string;
  /** The text after the phrase, for a verb that takes an argument. */
  argument: string | null;
  score: number;
}

/**
 * Verbs ranked by how well the query matches their phrase (suite principles §5.4). A query that starts with a verb's
 * phrase and a space passes the rest as its argument, and ranks first; verbs without an argument never take one.
 */
export function rankVerbs(
  commands: readonly CommandDefinition<unknown>[],
  query: string,
  t: (key: string) => string,
): RankedVerb[] {
  const text = query.trim();
  const ranked: RankedVerb[] = [];
  for (const command of commands) {
    const { verb } = command;
    if (!verb) continue;
    const phrase = t(verb.phrase);
    if (verb.argument && text.toLowerCase().startsWith(`${phrase.toLowerCase()} `)) {
      const argument = text.slice(phrase.length).trim();
      ranked.push({ command, phrase, argument, score: Number.MAX_SAFE_INTEGER });
      continue;
    }
    const match = fuzzyMatch(phrase, text);
    if (match) ranked.push({ command, phrase, argument: null, score: match.score });
  }
  return ranked.sort((a, b) => b.score - a.score || a.phrase.localeCompare(b.phrase));
}

export function createCommands(
  registry: Registry,
  context: ContextKeys,
  switchApplet: (appletId: string) => void = () => undefined,
): CommandRegistry {
  const ownerOf = (id: string): string | null => registry.appletOf.command.get(id) ?? null;
  const inScope = (id: string): boolean => {
    const command = registry.commands.get(id);
    return command !== undefined && (command.global === true || inApplet(ownerOf(id), context['applet.id']));
  };
  /** The registered applet a hand-off's id starts with (suite integration §5.5); null when it isn't there. */
  const handoffApplet = (command: CommandDefinition<unknown>): string | null =>
    registry.applets.find((a) => command.id.startsWith(`${a.id}.`))?.id ?? null;
  /** A hand-off shows only while its applet is registered; the shell's own (`shell.*`) belong to every applet. */
  const appletPresent = (command: CommandDefinition<unknown>): boolean =>
    !command.handoff || command.id.startsWith('shell.') || handoffApplet(command) !== null;
  const enabled = (id: string): boolean => {
    const command = registry.commands.get(id);
    return (
      command !== undefined && appletPresent(command) && inScope(id) && (command.when?.(context) ?? true)
    );
  };
  // A promise even when `run` throws synchronously or returns a plain value. A catalogue hand-off's arguments are
  // validated first: when they don't fit, nothing runs.
  const run = (id: string, raw: unknown, source: CommandContext['source']): Promise<unknown> =>
    new Promise((resolve) => {
      const command = registry.commands.get(id);
      if (!command) throw suiteError('NOT_FOUND', `Command ${id} is not registered`);
      const args = handoffArgs(id, raw);
      if (source !== 'api') {
        resolve(enabled(id) ? command.run(args, { context, source }) : undefined);
        return;
      }
      // A hand-off runs in its applet, whichever feature registered it.
      const owner = command.handoff ? handoffApplet(command) : ownerOf(id);
      if (owner !== null && owner !== context['applet.id'] && (command.handoff || !inScope(id)))
        switchApplet(owner);
      resolve(command.run(args, { context, source }));
    });
  return {
    run,
    execute: (id, args) => run(id, args, 'api'),
    exists: (id) => registry.commands.has(id),
    inScope,
    enabled,
    get: (id) => registry.commands.get(id),
    paletteCommands: () =>
      [...registry.commands.values()].filter((c) => c.palette !== false && enabled(c.id)),
    verbs: () =>
      [...registry.commands.values()].filter(
        (c) => c.verb !== undefined && appletPresent(c) && (c.when?.(context) ?? true),
      ),
    handoffsFor: (target) =>
      [...registry.commands.values()].filter((c) => {
        const kinds = c.handoff?.kinds;
        if (kinds === undefined || !appletPresent(c)) return false;
        if (target === 'environment' || kinds === 'environment') return kinds === target;
        return kinds.some((k) => k.applet === target.applet && k.kind === target.kind);
      }),
  };
}
