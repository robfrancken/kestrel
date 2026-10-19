# import-connections

Imports saved connections from TablePlus, DBeaver, Beekeeper Studio and Sequel Ace (WP 2.8, CONN-9). The core finds
and parses the other apps' files (`packages/core/src/importers/`); this feature is the wizard around it.

## Commands

| Id                           | What it does                                                                                                                                                                |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connections.importExternal` | Opens the import wizard; `{ source }` opens it at that app's connections. The connections feature shows "Import from other apps…" when this exists.                         |
| `importConnections.detect`   | Not in the palette. Returns the apps `connections.external.detect` checked, as `{ source, name, found, count }[]` with the app's name localized. The start page lists them. |

## The wizard

1. **Choose an app**: the sources `connections.external.detect` found, with their counts, and "Choose file…" for a
   file somewhere else (the system file dialog in the desktop app, a path prompt in the browser). Detection never
   looks in a folder macOS asks about first, such as Sequel Ace's app container, so that source shows as not found
   and its file is read only once chosen (ROB-129).
2. **Choose connections**: the candidates from `connections.external.read`, with engine, host and warnings. Supported
   ones start selected; unsupported engines are shown but can't be selected.
3. **Passwords**: "Also import saved passwords" only for sources that store them readably (DBeaver). Opting in reads
   the source again with `includeSecrets: true`, so the core holds the passwords for the import; they never reach the
   window. Other sources explain that passwords will be asked for on connect.
4. **Where to put them**: a new group named after the app (the default) or an existing group. The app's folders become
   groups inside it.
5. **Done**: imported, skipped with reasons, and which connections will ask for a password. The shell's connections
   store is refreshed.

## How it is shown

The wizard opens from the welcome view, where the shell renders no tab, panel or status bar, and the shell has no
extension point for a feature's own dialog. So the command mounts `ImportWizard.vue` as a small Vue app of its own
(`composables/wizard-host.ts`), with the feature context (core client, dialogs, platform, i18n) and a refresh of the
shell's connections store injected. It is unmounted on close and when the feature is disposed. If the shell gains a
dialog extension point, the component moves behind it unchanged.

## Services used

`core.connections.external.*`, `core.connections.list`, `dialogs.prompt`, `platform.openFile`, the shell's
`useConnectionsStore`.
