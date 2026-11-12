import type { MenuId, MenuModel, MenuModelItem } from '@suite/contracts';

import type { Registry } from '../shell/registry';
import type { ContextKeys, MenuContext, MenuContribution } from '../shell/types';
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

/** Roles after a menu's commands. On macOS, Quit and About live in the app menu the main process adds. */
const TRAILING_ROLES: Partial<Record<MenuId, string[]>> = {
  'app.file': ['-', 'quit'],
  'app.help': ['-', 'about'],
};

/**
 * The contributions to `menu` that show in `context`: their command is registered and active in the applet on screen,
 * and their `when` agrees. Sorted by group, then order.
 */
export function menuContributions(
  menus: readonly MenuContribution[],
  commands: Pick<CommandRegistry, 'exists' | 'inScope'>,
  menu: MenuId,
  context: MenuContext,
): MenuContribution[] {
  return menus
    .filter(
      (m) =>
        m.menu === menu &&
        commands.exists(m.command) &&
        commands.inScope(m.command) &&
        (m.when?.(context) ?? true),
    )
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
        // An editor-owned key (`editorKey`) shows no accelerator: Electron would take the key from the editor.
        const chord = command?.editorKey ? null : keymap.chordFor(entry.command);
        const args = entry.args?.(context);
        items.push({
          type: 'command',
          commandId: entry.command,
          label: entry.title ? t(entry.title) : command ? commandTitle(command, t) : t(entry.command),
          accelerator: chord ? toAccelerator(chord, platform) : null,
          enabled: commands.enabled(entry.command),
          ...(args === undefined ? {} : { args }),
        });
      }
      if (platform !== 'darwin') {
        const trailing = roleItems(TRAILING_ROLES[menu] ?? []);
        items.push(...(items.length === 0 ? trailing.slice(1) : trailing));
      }
      return items.length === 0 ? [] : [{ id: menu, label: t(`shell.menu.${menu.slice(4)}`), items }];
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
