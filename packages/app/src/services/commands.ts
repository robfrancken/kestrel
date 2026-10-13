import { suiteError } from '@suite/contracts';

import { inApplet, type Registry } from '../shell/registry';
import type { CommandContext, CommandDefinition, CommandService, ContextKeys } from '../shell/types';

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
  /** A hand-off shows only while the applet its id starts with is registered (suite integration §5.5). */
  const appletPresent = (command: CommandDefinition<unknown>): boolean =>
    !command.handoff || registry.applets.some((a) => command.id.startsWith(`${a.id}.`));
  const enabled = (id: string): boolean => {
    const command = registry.commands.get(id);
    return (
      command !== undefined && appletPresent(command) && inScope(id) && (command.when?.(context) ?? true)
    );
  };
  // A promise even when `run` throws synchronously or returns a plain value.
  const run = (id: string, args: unknown, source: CommandContext['source']): Promise<unknown> =>
    new Promise((resolve) => {
      const command = registry.commands.get(id);
      if (!command) throw suiteError('NOT_FOUND', `Command ${id} is not registered`);
      if (source !== 'api') {
        resolve(enabled(id) ? command.run(args, { context, source }) : undefined);
        return;
      }
      const owner = ownerOf(id);
      if (!inScope(id) && owner !== null) switchApplet(owner);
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
    handoffsFor: (target) =>
      [...registry.commands.values()].filter((c) => {
        const kinds = c.handoff?.kinds;
        if (kinds === undefined || !appletPresent(c)) return false;
        if (target === 'environment' || kinds === 'environment') return kinds === target;
        return kinds.some((k) => k.applet === target.applet && k.kind === target.kind);
      }),
  };
}
