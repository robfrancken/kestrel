import type { MenuId, MenuModel, MenuModelItem } from '@suite/contracts';

import type { Registry } from '../shell/registry';
import { APPLET_MENU, type ContextKeys, type MenuContext, type MenuContribution } from '../shell/types';
import { commandTitle, type CommandRegistry, type Translate } from './commands';
import { toAccelerator, type Keymap, type Platform } from './keybindings';

// The native application menu (WP 0.4 item 15, spec 03 §7.3): built from the `app.*` menu contributions, commands
// and resolved accelerators, and sent to the main process.

const APP_MENUS: MenuId[] = [
  'app.file',
  'app.edit',
  'app.view',
  'app.connection',
  'app.query',
  'app.window',
  'app.help',
];

const ROLES: Partial<Record<MenuId, string[]>> = {
  'app.edit': ['undo', 'redo', '-', 'cut', 'copy', 'paste', 'selectAll'],
  'app.window': ['minimize', 'zoom'],
};

/** View ends with Actual Size, Zoom In, Zoom Out and full screen (hunt 5, F6). */
const VIEW_ROLES = ['-', 'resetZoom', 'zoomIn', 'zoomOut', '-', 'togglefullscreen'];

/**
 * Roles after a menu's commands. On macOS the Window menu ends with Bring All to Front, and the system lists the open
 * windows after it (hunt 5, F4); Quit and About live in the app menu the main process adds.
 */
const TRAILING_ROLES: Record<'darwin' | 'other', Partial<Record<MenuId, string[]>>> = {
  darwin: { 'app.view': VIEW_ROLES, 'app.window': ['-', 'front'] },
  other: { 'app.file': ['-', 'quit'], 'app.view': VIEW_ROLES, 'app.help': ['-', 'about'] },
};

/**
 * The contributions to `menu` that show in `context`: their command is registered and active in the applet on screen,
 * their `when` agrees, and no other one that shows `replaces` it. Sorted by group, then order.
 */
export function menuContributions(
  menus: readonly MenuContribution[],
  commands: Pick<CommandRegistry, 'exists' | 'inScope'>,
  menu: MenuId,
  context: MenuContext,
): MenuContribution[] {
  const shown = menus.filter(
    (m) =>
      m.menu === menu &&
      commands.exists(m.command) &&
      commands.inScope(m.command) &&
      (m.when?.(context) ?? true),
  );
  const replaced = new Set(shown.flatMap((m) => (m.replaces ? [m.replaces] : [])));
  return shown
    .filter((m) => !replaced.has(m.command))
    .sort((a, b) => (a.group ?? '').localeCompare(b.group ?? '') || (a.order ?? 0) - (b.order ?? 0));
}

const roleItems = (roles: string[]): MenuModelItem[] =>
  roles.map((role) => (role === '-' ? { type: 'separator' } : { type: 'role', role }));

export function buildMenuModel(deps: {
  registry: Registry;
  commands: CommandRegistry;
  keymap: Keymap;
  context: ContextKeys;
  platform: Platform;
  t: Translate;
}): MenuModel {
  const { registry, commands, keymap, context, platform, t } = deps;
  /** A menu's title; the applet's own menu takes the title of the applet on screen, when it gives one. */
  const title = (menu: MenuId): string => {
    const applet =
      menu === APPLET_MENU ? registry.applets.find((a) => a.id === context['applet.id']) : undefined;
    return t(applet?.menuTitle ?? `shell.menu.${menu.slice(4)}`);
  };
  return {
    menus: APP_MENUS.flatMap((menu) => {
      const roles = roleItems(ROLES[menu] ?? []);
      const entries = menuContributions(registry.menus, commands, menu, context);
      const items: MenuModelItem[] = [...roles];
      let group: string | undefined;
      for (const entry of entries) {
        if (items.length > 0 && entry.group !== group) items.push({ type: 'separator' });
        group = entry.group;
        const command = commands.get(entry.command);
        const chord = keymap.chordFor(entry.command);
        const accelerator = chord ? toAccelerator(chord, platform) : null;
        const args = entry.args?.(context);
        items.push({
          type: 'command',
          commandId: entry.command,
          label: entry.title ? t(entry.title) : command ? commandTitle(command, t) : t(entry.command),
          accelerator,
          enabled: commands.enabled(entry.command),
          // An editor-owned key (`editorKey`) shows in the menu, which leaves the key to the editor (hunt 5, F9).
          ...(command?.editorKey && accelerator ? { registerAccelerator: false } : {}),
          ...(args === undefined ? {} : { args }),
        });
      }
      const trailing = roleItems(TRAILING_ROLES[platform === 'darwin' ? 'darwin' : 'other'][menu] ?? []);
      items.push(...(items.length === 0 ? trailing.slice(1) : trailing));
      return items.length === 0 ? [] : [{ id: menu, label: title(menu), items }];
    }),
  };
}

/** Sends the model when it changes, at most every 100 ms. Returns a function that schedules a send. */
export function createMenuSync(
  build: () => MenuModel,
  send: (model: MenuModel) => void,
  delayMs = 100,
): { schedule(): void; dispose(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = '';
  return {
    schedule() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const model = build();
        const text = JSON.stringify(model);
        if (text === last) return;
        last = text;
        send(model);
      }, delayMs);
    },
    dispose() {
      if (timer) clearTimeout(timer);
    },
  };
}
