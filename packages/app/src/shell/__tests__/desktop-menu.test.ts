import type { MenuModel, MenuModelItem } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import consoleLog from '#app/applets/database/features/console-log/feature';
import history from '#app/applets/database/features/history/feature';
import savedQueries from '#app/applets/database/features/saved-queries/feature';
import snippets from '#app/applets/database/features/snippets/feature';
import { defineFeature } from '../types';
import { fixtureCatalog, fixtureFeature } from './fixtures/everything';
import {
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  recordingPreload,
  settle,
  type TestApp,
} from './harness';

// Hunt 5 (the built desktop app): closing a window from the menu and the keyboard (F3), View items that can't act are
// off (F8), short menu labels (design question 5) and only as many applet shortcuts as applets (design question 6).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

// Mod is Ctrl here: the preload says Linux.
const closeKey = (): void => {
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true }),
  );
};

const items = (model: MenuModel | undefined, menu: string): MenuModelItem[] =>
  model?.menus.find((m) => m.id === menu)?.items ?? [];
const item = (model: MenuModel | undefined, menu: string, commandId: string): MenuModelItem | undefined =>
  items(model, menu).find((i) => i.type === 'command' && i.commandId === commandId);

const note = (a: TestApp, text: string): string =>
  a.shell.tabs.open({
    type: 'fixture.note',
    title: text,
    connectionId: CONNECTION_IDS.localSqlite,
    pinned: false,
    payload: { text },
  });

describe('closing the window (F3)', () => {
  it('offers Close window with ⇧⌘W in File', async () => {
    const { preload, models } = recordingPreload();
    app = await mountTestApp({ preload });
    await settle(150);
    expect(item(models.at(-1), 'app.file', 'app.closeWindow')).toMatchObject({
      label: 'Close window',
      accelerator: 'CmdOrCtrl+Shift+W',
      enabled: true,
    });
  });

  it('closes the tab with ⌘W while one is open, then the window', async () => {
    const { preload, closes } = recordingPreload();
    app = await mountTestApp({ preload });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    note(app, 'a');
    await settle();
    closeKey();
    await settle();
    expect(app.shell.workspace.tabs).toEqual([]);
    expect(closes()).toBe(0);
    closeKey();
    await settle();
    expect(closes()).toBe(1);
  });

  it('leaves ⌘W to any other command that can close something first, such as a scratchpad tab', async () => {
    let open = true;
    const scratch = defineFeature({
      id: 'scratch',
      commands: [
        {
          id: 'scratch.closeTab',
          title: 'scratch.closeTab',
          keybinding: { key: 'Mod+W' },
          when: () => open,
          run: () => {
            open = false;
          },
        },
      ],
    });
    const { preload, closes } = recordingPreload();
    app = await mountTestApp({ preload, features: [fixtureFeature, scratch], catalogs: [fixtureCatalog] });
    closeKey();
    await settle();
    expect([open, closes()]).toEqual([false, 0]);
    closeKey();
    await settle();
    expect(closes()).toBe(1);
  });
});

describe('View items without a connection (F8)', () => {
  it('turns off the sidebar and the database panels until a connection is open', async () => {
    app = await mountTestApp({
      features: [
        fixtureFeature,
        ...[history, savedQueries, snippets, consoleLog].map((feature) => ({ feature, applet: 'database' })),
      ],
    });
    app.shell.workspace.home = false;
    await settle();
    const ids = ['app.toggleSidebar', 'history.show', 'savedQueries.show', 'snippets.show', 'consoleLog.toggle'];
    const enabled = (): boolean[] => ids.map((id) => app?.shell.commands.enabled(id) ?? null) as boolean[];
    expect(enabled()).toEqual(ids.map(() => false));
    await openConnection(app, CONNECTION_IDS.localSqlite);
    await settle();
    expect(enabled()).toEqual(ids.map(() => true));
  });
});

describe('menu labels and applet shortcuts', () => {
  it('keeps menu labels short, without the palette’s explanations (design question 5)', async () => {
    const { preload, models } = recordingPreload();
    app = await mountTestApp({ preload });
    await settle(150);
    const label = (menu: string, id: string): string | undefined => {
      const found = item(models.at(-1), menu, id);
      return found?.type === 'command' ? found.label : undefined;
    };
    expect(label('app.view', 'app.toggleSidebar')).toBe('Toggle sidebar');
    expect(label('app.view', 'app.toggleRightPanel')).toBe('Toggle right panel');
    expect(label('app.view', 'app.toggleBottomPanel')).toBe('Toggle bottom panel');
    expect(label('app.view', 'app.toggleTheme')).toBe('Toggle light and dark theme');
    expect(label('app.window', 'app.splitRight')).toBe('Split right');
    expect(label('app.window', 'app.splitDown')).toBe('Split down');
    expect(label('app.window', 'app.closePane')).toBe('Close pane');
  });

  it('has a Switch to applet shortcut per applet, not nine (design question 6)', async () => {
    app = await mountTestApp();
    const positions = [...app.shell.registry.commands.keys()].filter((id) => /^app\.switchApplet\d$/.test(id));
    const applets = app.shell.registry.applets.length;
    expect(applets).toBeLessThan(9);
    expect(positions).toEqual(Array.from({ length: applets }, (_, i) => `app.switchApplet${i + 1}`));
  });
});
