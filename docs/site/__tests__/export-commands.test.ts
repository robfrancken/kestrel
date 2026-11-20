// @vitest-environment happy-dom
import { brand, withBrand } from '@suite/brand';
import { mountApp } from '@suite/app';
import { afterAll, describe, expect, it } from 'vitest';

import type { Registry } from '../../../packages/app/src/shell/registry';
import type { CommandDefinition } from '../../../packages/app/src/shell/types';
import { exportCommands } from '../scripts/export-commands';

function command(partial: Partial<CommandDefinition<unknown>> & { id: string }): CommandDefinition<unknown> {
  return { title: `t.${partial.id}`, run: () => undefined, ...partial };
}

function registry(
  commands: CommandDefinition<unknown>[],
  menus: Registry['menus'] = [],
  applets: Registry['applets'] = [],
): Registry {
  return {
    commands: new Map(commands.map((c) => [c.id, c])),
    menus,
    applets,
    appletOf: { command: new Map(commands.map((c) => [c.id, c.id.startsWith('app.') ? null : 'database'])) },
  } as unknown as Registry;
}

const titles: Record<string, string> = {
  't.app.palette': 'Command palette',
  't.grid.refresh': 'Refresh {brand} data',
  't.app.goToApplet.database': '{applet.database.title}',
  't.app.about': 'About {brand} {applet.database}',
  't.app.switchApplet1': 'Switch to {applet}',
  't.menuTitle': 'Tables',
  'cat.app': 'App',
  'shell.menu.file': 'File',
};
const t = (key: string, params?: Readonly<Record<string, string | number>>): string =>
  Object.entries(params ?? {}).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    titles[key] ?? key,
  );

describe('exportCommands', () => {
  it('lists every command with its English title, category and applet', () => {
    const out = exportCommands(
      registry([command({ id: 'app.palette', category: 'cat.app' }), command({ id: 'grid.refresh' })]),
      t,
    );
    expect(out.commands.map((c) => [c.id, c.title, c.category, c.applet])).toEqual([
      ['app.palette', 'Command palette', 'App', null],
      ['grid.refresh', 'Refresh {brand} data', null, 'database'],
    ]);
  });

  it('gives each platform its default keys, as the app shows them', () => {
    const out = exportCommands(
      registry([
        command({ id: 'app.palette', keybinding: { key: 'Mod+Shift+P' } }),
        command({ id: 'grid.refresh', keybinding: { mac: 'Cmd+R', key: 'F5' } }),
        command({ id: 'grid.copy' }),
      ]),
      t,
    );
    expect(out.commands.map((c) => c.keys)).toEqual([
      { mac: '⇧⌘P', win: 'Ctrl+Shift+P', linux: 'Ctrl+Shift+P' },
      { mac: '⌘R', win: 'F5', linux: 'F5' },
      { mac: null, win: null, linux: null },
    ]);
  });

  it('lists the menus a command appears in, with the menu-entry title when it overrides the command', () => {
    const out = exportCommands(
      registry(
        [command({ id: 'app.palette' })],
        [
          { menu: 'app.file', command: 'app.palette' },
          { menu: 'tabContext', command: 'app.palette', title: 't.grid.refresh' },
        ],
      ),
      t,
    );
    expect(out.commands[0]?.menus).toEqual([
      { menu: 'app.file', title: null },
      { menu: 'tabContext', title: 'Refresh {brand} data' },
    ]);
  });

  // Hunt 5, design question 3: an applet's own menu has the Query menu's place, titled by the applet.
  it('gives an entry in the applet’s own menu that applet’s menu title', () => {
    const out = exportCommands(
      registry(
        [command({ id: 'grid.refresh' }), command({ id: 'app.palette' })],
        [
          { menu: 'app.query', command: 'grid.refresh' },
          { menu: 'app.query', command: 'app.palette' },
        ],
        [{ id: 'database', title: 't.title', icon: {}, order: 1, menuTitle: 't.menuTitle' }],
      ),
      t,
    );
    expect(out.commands.map((c) => c.menus)).toEqual([
      [{ menu: 'app.query', title: null, menuTitle: 'Tables' }],
      [{ menu: 'app.query', title: null }],
    ]);
  });

  it('writes {applet.<id>} placeholders back in place of applet names and titles', () => {
    const out = exportCommands(
      registry([command({ id: 'app.goToApplet.database' }), command({ id: 'app.about' })]),
      (key) => withBrand(t(key)),
    );
    expect(out.commands.map((c) => c.title)).toEqual([
      '{applet.database.title}',
      'About {brand} {applet.database}',
    ]);
  });

  it("fills a title's params, then writes the applet placeholder back", () => {
    const out = exportCommands(
      registry([command({ id: 'app.switchApplet1', titleParams: { applet: brand.applets.database.name } })]),
      t,
    );
    expect(out.commands[0]?.title).toBe('Switch to {applet.database}');
  });

  it('writes {brand} back in place of the product name, so the export never names the product', () => {
    const branded = (key: string): string => t(key).replaceAll('{brand}', brand.name);
    const out = exportCommands(registry([command({ id: 'grid.refresh' })]), branded);
    expect(out.commands[0]?.title).toBe('Refresh {brand} data');
  });
});

describe('the committed export', () => {
  let unmount = (): void => undefined;
  // The app loads its lazy components (dialogs, panels) after mounting; let them finish before tearing down.
  afterAll(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    unmount();
  });

  it('matches the registry the app builds (run `pnpm docs:commands` after changing a command)', async () => {
    const el = document.createElement('div');
    document.body.append(el);
    const app = await mountApp(el, { preload: null, storage: null });
    unmount = () => app.unmount();
    const t = (key: string, params?: Readonly<Record<string, string | number>>): string =>
      params ? app.shell.i18n.global.t(key, params) : app.shell.i18n.global.t(key);
    const exported = exportCommands(app.shell.registry, t);

    expect(exported.commands.length).toBe(app.shell.registry.commands.size);
    expect(exported.commands.length).toBeGreaterThan(10);
    await expect(`${JSON.stringify(exported, null, 2)}\n`).toMatchFileSnapshot('../.generated/commands.json');
    // Mounting the whole app transforms hundreds of modules on a cold run.
  }, 60_000);
});
