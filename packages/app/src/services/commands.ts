import { suiteError } from '@suite/contracts';

import { inApplet, type Registry } from '../shell/registry';
import { fuzzyMatch } from './fuzzy';
import type {
  CommandContext,
  CommandDefinition,
  CommandReason,
  CommandService,
  ContextKeys,
} from '../shell/types';
import { handoffArgs } from './handoffs';

/** Translates an i18n key, filling named params; a key with no string comes back as itself. */
export type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string;

/**
 * A command's title in the interface language, its params filled. Every list of commands (the palette, the keymap
 * editor, the menu bar, a notification's action) translates titles here, so `titleParams` always applies.
 */
export function commandTitle(
  command: Pick<CommandDefinition<unknown>, 'title' | 'titleParams'>,
  t: Translate,
): string {
  return command.titleParams ? t(command.title, command.titleParams) : t(command.title);
}

/** The shell's command service, less `titleOf`: the shell fills that in, as it needs the interface language. */
export interface CommandRegistry extends Omit<CommandService, 'titleOf'> {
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
  /** The applet a command belongs to (a hand-off's, by its id); null for the shell's own and suite-wide ones. */
  appletOf(id: string): string | null;
  /** Commands the palette offers right now. */
  paletteCommands(): CommandDefinition<unknown>[];
  /**
   * Palette commands that are off right now, so the palette can say why one it doesn't offer is missing: each with the
   * applet it belongs to when that applet isn't on screen, else null (its `when` fails), and then its `whyNot` key.
   */
  unavailableCommands(): {
    command: CommandDefinition<unknown>;
    applet: string | null;
    reason: CommandReason | null;
  }[];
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

/** A command that matches the palette's query. */
export interface RankedCommand {
  command: CommandDefinition<unknown>;
  title: string;
  category: string;
  score: number;
}

/** How well the query starts one of a command's keywords (or a word in one); null when it starts none. */
function keywordScore(keywords: string, query: string): number | null {
  const needle = query.trim().toLowerCase();
  let best: number | null = null;
  for (const keyword of keywords.split(',')) {
    const words = keyword.trim().toLowerCase();
    if (!words.startsWith(needle) && !words.includes(` ${needle}`)) continue;
    const score = fuzzyMatch(words, needle)?.score ?? 0;
    if (best === null || score > best) best = score;
  }
  return best;
}

/**
 * The palette's commands that match the query (WP 0.4 item 7): a fuzzy match on the category and title, else on the
 * title alone; then, below every title match, the command's keywords. An empty query lists them all by category,
 * then title.
 */
export function rankCommands(
  commands: readonly CommandDefinition<unknown>[],
  query: string,
  t: Translate,
): RankedCommand[] {
  const byTitle: RankedCommand[] = [];
  const byKeyword: RankedCommand[] = [];
  for (const command of commands) {
    const category = command.category ? t(command.category) : '';
    const title = commandTitle(command, t);
    const match = fuzzyMatch(`${category} ${title}`, query) ?? fuzzyMatch(title, query);
    if (match) {
      byTitle.push({ command, title, category, score: match.score });
      continue;
    }
    const score = command.keywords ? keywordScore(t(command.keywords), query) : null;
    if (score !== null) byKeyword.push({ command, title, category, score });
  }
  if (query.trim() === '')
    return byTitle.sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
  const best = (a: RankedCommand, b: RankedCommand): number => b.score - a.score;
  return [...byTitle.sort(best), ...byKeyword.sort(best)];
}

/**
 * A Project is a workspace (UI design pass principle 9, UI-19): an applet's hand-off for another Project's thing
 * switches the window to that Project before it runs, wherever it came from (a link, Search, another applet).
 */
export interface HandoffProjects {
  /** The window's Project, null for No project; undefined while there are no Projects (the lab is off). */
  current(): string | null | undefined;
  /** Switches the window to `projectId` (null: No project) before `command` runs there. */
  switchTo(projectId: string | null, command: CommandDefinition<unknown>): Promise<void>;
}

/** The Project a hand-off's envelope names, if any. */
function envelopeProject(args: unknown): string | undefined {
  if (typeof args !== 'object' || args === null || !('projectId' in args)) return undefined;
  return typeof args.projectId === 'string' ? args.projectId : undefined;
}

/**
 * The Project a hand-off's thing lives in: its applet's answer when it has one, else the envelope's; undefined when
 * neither names one. An applet that can't tell (its lookup failed) leaves it to the envelope.
 */
async function handoffProject(
  command: CommandDefinition<unknown>,
  args: unknown,
): Promise<string | null | undefined> {
  const own = await command.handoff?.projectOf?.(args).catch(() => undefined);
  return own !== undefined ? own : envelopeProject(args);
}

export function createCommands(
  registry: Registry,
  context: ContextKeys,
  switchApplet: (appletId: string) => void = () => undefined,
  projects?: HandoffProjects,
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
      // An applet's hand-off for another Project's thing switches the window there first (the shell's own, such as Open
      // in editor, act app-wide); then it runs in its applet, whichever feature registered it.
      const before = (async () => {
        const current = projects?.current();
        if (!projects || current === undefined || !command.handoff || handoffApplet(command) === null) return;
        const target = await handoffProject(command, args);
        if (target !== undefined && target !== current) await projects.switchTo(target, command);
      })();
      resolve(
        before.then(() => {
          const owner = command.handoff ? handoffApplet(command) : ownerOf(id);
          // A hand-off brings its applet on screen even when it is the active one, so a page or Home over it gives way
          // (a Project page's "Add as a connection" over Databases).
          if (owner !== null && (command.handoff ? true : owner !== context['applet.id'] && !inScope(id)))
            switchApplet(owner);
          return command.run(args, { context, source });
        }),
      );
    });
  return {
    run,
    execute: (id, args) => run(id, args, 'api'),
    exists: (id) => registry.commands.has(id),
    inScope,
    enabled,
    get: (id) => registry.commands.get(id),
    appletOf: (id) => {
      const command = registry.commands.get(id);
      return command?.handoff ? handoffApplet(command) : ownerOf(id);
    },
    paletteCommands: () =>
      [...registry.commands.values()].filter((c) => c.palette !== false && enabled(c.id)),
    unavailableCommands: () =>
      [...registry.commands.values()]
        .filter((c) => c.palette !== false && appletPresent(c) && !enabled(c.id))
        .map((command) => {
          const here = inScope(command.id);
          return {
            command,
            applet: here ? null : ownerOf(command.id),
            reason: here ? (command.whyNot?.(context) ?? null) : null,
          };
        }),
    verbs: () =>
      [...registry.commands.values()].filter(
        (c) => c.verb !== undefined && appletPresent(c) && (c.when?.(context) ?? true),
      ),
    // The target's own applet's hand-offs first, in the order they were registered, then the others': a link's Open
    // runs the first one, so it always opens the thing in its own applet (B7: the database applet's "from .env" acts on
    // a site, and is listed after the sites applet's own).
    handoffsFor: (target) =>
      [...registry.commands.values()]
        .filter((c) => {
          const kinds = c.handoff?.kinds;
          if (kinds === undefined || !appletPresent(c)) return false;
          if (target === 'environment' || kinds === 'environment') return kinds === target;
          return kinds.some((k) => k.applet === target.applet && k.kind === target.kind);
        })
        .sort((a, b) =>
          target === 'environment'
            ? 0
            : Number(!a.id.startsWith(`${target.applet}.`)) - Number(!b.id.startsWith(`${target.applet}.`)),
        ),
  };
}
