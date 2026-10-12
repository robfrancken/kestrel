import { brand } from '@suite/brand';

import {
  formatChord,
  parseChord,
  specFor,
  type Platform,
} from '../../../packages/app/src/services/keybindings';
import type { Registry } from '../../../packages/app/src/shell/registry';
import type { CommandDefinition } from '../../../packages/app/src/shell/types';

// The keyboard shortcuts page's data (WP 3.5): every command the app registers, with its English title, its
// default keys per platform (shown the way the app shows them) and the menus it appears in. The data comes from
// the real app: __tests__/export-commands.test.ts mounts it on the mock core and compares this export with the
// committed .generated/commands.json. `pnpm docs:commands` rewrites that file; `pnpm docs:build` does it first.

export interface ExportedCommand {
  id: string;
  title: string;
  category: string | null;
  /** The applet that owns the command; null: available in every applet. */
  applet: string | null;
  /** Default keys as shown in the app, e.g. '⇧⌘P' and 'Ctrl+Shift+P'; null when unbound. */
  keys: Record<'mac' | 'win' | 'linux', string | null>;
  /** Where the command appears; `title` is set when the menu entry has its own wording. */
  menus: { menu: string; title: string | null }[];
}

export interface CommandExport {
  commands: ExportedCommand[];
}

const PLATFORMS = { mac: 'darwin', win: 'win32', linux: 'linux' } as const satisfies Record<string, Platform>;

/**
 * Builds the export from the app's registry and its English translations. The product name goes back to
 * `{brand}`, so the committed file never names the product (`pnpm brand:check`); the docs site fills it in.
 */
export function exportCommands(
  registry: Pick<Registry, 'commands' | 'menus' | 'appletOf'>,
  t: (key: string) => string,
): CommandExport {
  const text = (key: string): string => t(key).replaceAll(brand.name, '{brand}');
  const keys = (spec: CommandDefinition<unknown>['keybinding']): ExportedCommand['keys'] =>
    Object.fromEntries(
      Object.entries(PLATFORMS).map(([name, platform]) => {
        const binding = spec ? specFor(spec, platform) : null;
        const chord = binding ? parseChord(binding, platform) : null;
        return [name, chord ? formatChord(chord, platform) : null];
      }),
    ) as ExportedCommand['keys'];
  return {
    commands: [...registry.commands.values()].map((command) => ({
      id: command.id,
      title: text(command.title),
      category: command.category ? text(command.category) : null,
      applet: registry.appletOf.command.get(command.id) ?? null,
      keys: keys(command.keybinding),
      menus: registry.menus
        .filter((entry) => entry.command === command.id)
        .map((entry) => ({ menu: entry.menu, title: entry.title ? text(entry.title) : null })),
    })),
  };
}
