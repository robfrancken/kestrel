# @suite/app

The renderer (spec 01 §2.3): the shell every applet and feature plugs into, and `mountApp()`. Vue 3, Pinia, vue-i18n, and only the `Common*` components from `@suite/ui-kit`.

```bash
pnpm dev:web                              # the app in a browser against the mock core (spec 03 §13)
open 'http://localhost:5173/?scenario=huge'  # pick a fixture set: default, empty, huge, slow, errors
pnpm --filter @suite/app test:web     # Playwright browser flows (test/browser/)
pnpm vitest run --project app             # unit and component tests
```

`#/dev/ui` shows every `Common*` component (dev builds only).

## Mounting

```ts
import '@suite/app/styles.css'; // the ui-kit's styles, and every source Tailwind must scan for class names
import { mountApp } from '@suite/app';

await mountApp('#app'); // uses window.suite (spec 02 §10) when present, else the mock core
```

| Option                            | Meaning                                                                                |
| --------------------------------- | -------------------------------------------------------------------------------------- |
| `connector`                       | `() => Promise<RpcTransport>`: opens a transport to the core, again after each restart |
| `transport`                       | A single transport (can't reconnect)                                                   |
| `preload`                         | The preload API; default `window.suite`; `null` forces browser mode                    |
| `scenario`, `storage`             | Mock mode: fixture set (default `?scenario=`) and persistence (default `localStorage`) |
| `applets`, `features`, `catalogs` | Replace applet, feature and locale discovery (tests)                                   |

Wiring the desktop renderer to `mountApp()` (and the Vue and Tailwind plugins in its build) belongs to WP 1.8.

## Applets

The app is a suite of applets (spec 00 §1.1, 03 §4.1). Each is a folder, `src/applets/<id>/`, with an `applet.ts` and its features in `features/`; all are found automatically. The database applet (`database`) is the only one so far, so the switcher is hidden.

```ts
// src/applets/database/applet.ts
export default defineApplet({ id: 'database', title: 'database.title', icon: Database, order: 1 });
```

- An applet's commands, keybindings, panels, status bar items and menu entries are active only while it is on screen; set `global: true` on a command to keep it active everywhere. Executing another applet's command by id switches to that applet first.
- Suite-wide features (settings) live in `src/features/<id>/` and are always active.
- Each applet keeps its own layout per window (`WorkspaceState`, spec 02 §2.10). Shell tabs belong to the database applet's connections; a later applet's spec decides how it keeps its own.
- Applets never import each other, and the shell never imports an applet (lint).
- Write the product name as `{brand}` and an applet's name as `{applet.<id>}` (or `{applet.<id>.descriptor}`, `{applet.<id>.title}`) in locale strings; the shell fills them in from `@suite/brand`.

## Writing a feature

A feature is one folder, `src/applets/<applet>/features/<id>/` (or `src/features/<id>/` for a suite-wide one), found automatically (spec 03 §5):

```ts
// src/applets/database/features/notes/feature.ts
import { FileText } from '@lucide/vue';

import { defineFeature } from '../../../../shell/types';

export default defineFeature({
  id: 'notes', // must equal the folder name
  tabTypes: [
    {
      type: 'notes.note',
      component: () => import('./components/NoteTab.vue'),
      icon: FileText,
      title: (tab) => tab.title,
    },
  ],
  commands: [
    {
      id: 'notes.new',
      title: 'notes.command.new',
      category: 'notes.category',
      keybinding: { key: 'Mod+Alt+N' },
      run: () => undefined,
    },
  ],
  menus: [{ menu: 'app.file', command: 'notes.new', group: '2-notes' }],
  setup(ctx) {
    // ctx: core, commands, tabs, panels, dialogs, toasts, context, services, platform, i18n (spec 02 §9.1)
  },
});
```

Put every string in the feature's `locales/en.json` under `<id>.`; titles and categories are i18n keys. Components use `useShell()` (the same services `setup` gets) and `useCore()` from `src/shell/use-shell.ts`. A duplicate feature id, command id, tab type, panel, status bar item or settings section throws at startup. Features never import each other (lint).

## What the shell provides

| Piece                                                                                                                                                                                                                                | Where                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ |
| Feature API and service types (spec 02 §9.1–9.3), `defineApplet`, `defineFeature`                                                                                                                                                    | `src/shell/types.ts`     |
| `useShell()`, `useCore()`                                                                                                                                                                                                            | `src/shell/use-shell.ts` |
| Shared stores: `useWorkspaceStore` (active applet, active connection, tabs per connection, layout per applet), `useConnectionsStore` (call `upsert` after `connections.save`, `opened` after `connections.open`), `useSettingsStore` | `src/shell/stores/`      |
| Shared components: `EnvironmentBadge`, `EngineIcon`, `ShortcutHint`, `EmptyState`, `ErrorBlock`, `ConnectionColorDot`                                                                                                                | `src/shared/components/` |
| `createResultRowSource(core, result)`: a grid `RowSource` over `results.rows` (50,000-row LRU, 1,000-row windows, prefetch)                                                                                                          | `src/shared/grid/`       |
| Browser test helpers: `test` with the `mockApp` dev server, `openApp`, `openPalette`, `runFromPalette`, `activeTabTitle` ([test/browser/README.md](test/browser/README.md))                                                          | `test/browser/_harness/` |

To open a connection in this window, a feature calls `core.connections.open({ id })`, then `useConnectionsStore().opened(info)` and `useWorkspaceStore().setActiveConnection(id)`. Tabs belong to the active connection; `tabs.open` throws without one.

The default `executionConfirm` service is a basic dialog listing the statements (WP 2.6 replaces it); `activeRow` is a reactive store.

## Commands

| Command                                                                                       | Default shortcut                                |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `app.commandPalette`                                                                          | ⌘K / Ctrl+K                                     |
| `app.newWindow`                                                                               | ⇧⌘N / Ctrl+Shift+N                              |
| `app.closeTab`, `app.reopenClosedTab`                                                         | ⌘W, ⇧⌘T / Ctrl+W, Ctrl+Shift+T                  |
| `app.nextTab`, `app.previousTab`                                                              | ⌃Tab, ⌃⇧Tab / Ctrl+Tab, Ctrl+Shift+Tab          |
| `app.toggleSidebar`, `app.toggleRightPanel`, `app.toggleBottomPanel`                          | ⌘B, ⌥⌘B, ⌘J / Ctrl+B, Ctrl+Alt+B, Ctrl+J        |
| `app.toggleTheme`                                                                             | —                                               |
| `app.switchApplet` (`{ appletId }`), `app.switchApplet1`…`9`, `app.goToApplet.<id>` (palette) | ⌥⌘1–9 / Ctrl+Alt+1–9 (with two or more applets) |

Users rebind any command with `keymap.overrides` (`null` unbinds); `shell.keymap.value.conflicts()` lists chords bound twice. Typing in an input or editor never triggers a binding without Ctrl, ⌘ or Alt.
