import { appletTitle, brand, type BrandAppletId } from '@suite/brand';

import { commandTitle, type Translate } from '../../../packages/app/src/services/commands';
import {
  formatChord,
  parseChord,
  specFor,
  type Platform,
} from '../../../packages/app/src/services/keybindings';
import type { Registry } from '../../../packages/app/src/shell/registry';
import { APPLET_MENU, type CommandDefinition } from '../../../packages/app/src/shell/types';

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
  /**
   * Where the command appears; `title` is set when the menu entry has its own wording, and `menuTitle` when the menu is
   * the applet's own (APPLET_MENU), which the applet titles ("Scratchpad").
   */
  menus: { menu: string; title: string | null; menuTitle?: string }[];
}

export interface CommandExport {
  commands: ExportedCommand[];
}

const PLATFORMS = { mac: 'darwin', win: 'win32', linux: 'linux' } as const satisfies Record<string, Platform>;

const APPLET_IDS = Object.keys(brand.applets) as BrandAppletId[];

/** Puts the placeholders back: applet titles, then applet names, then the product name. */
function unbrand(text: string): string {
  const titled = APPLET_IDS.reduce(
    (acc, id) => acc.replaceAll(appletTitle(id), `{applet.${id}.title}`),
    text,
  );
  const named = APPLET_IDS.reduce(
    (acc, id) => acc.replaceAll(brand.applets[id].name, `{applet.${id}}`),
    titled,
  );
  return named.replaceAll(brand.name, '{brand}');
}

/**
 * Builds the export from the app's registry and its English translations. Product and applet names go back to
 * `{brand}` and `{applet.<id>}`, so the committed file never names them (`pnpm brand:check`); the docs site fills
 * them in.
 */
export function exportCommands(
  registry: Pick<Registry, 'commands' | 'menus' | 'appletOf' | 'applets'>,
  t: Translate,
): CommandExport {
  const text = (key: string): string => unbrand(t(key));
  /** The applet's own menu's title, for an entry in that menu by a command of an applet that titles it. */
  const menuTitle = (menu: string, applet: string | null): string | undefined => {
    const key = menu === APPLET_MENU ? registry.applets.find((a) => a.id === applet)?.menuTitle : undefined;
    return key ? text(key) : undefined;
  };
  const keys = (spec: CommandDefinition<unknown>['keybinding']): ExportedCommand['keys'] =>
    Object.fromEntries(
      Object.entries(PLATFORMS).map(([name, platform]) => {
        const binding = spec ? specFor(spec, platform) : null;
        const chord = binding ? parseChord(binding, platform) : null;
        return [name, chord ? formatChord(chord, platform) : null];
      }),
    ) as ExportedCommand['keys'];
  return {
    commands: [...registry.commands.values()].map((command) => {
      const applet = registry.appletOf.command.get(command.id) ?? null;
      return {
        id: command.id,
        title: unbrand(commandTitle(command, t)),
        category: command.category ? text(command.category) : null,
        applet,
        keys: keys(command.keybinding),
        menus: registry.menus
          .filter((entry) => entry.command === command.id)
          .map((entry) => {
            const own = menuTitle(entry.menu, applet);
            return {
              menu: entry.menu,
              title: entry.title ? text(entry.title) : null,
              ...(own ? { menuTitle: own } : {}),
            };
          }),
      };
    }),
  };
}
