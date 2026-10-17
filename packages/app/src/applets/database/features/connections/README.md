# connections

Everything the user touches to create, organize, test and open saved connections in the database applet, and the
prompt dialogs the core relies on while connecting (WP 1.11).

## What it does

- **Welcome view** (`welcomeView`): saved connections as a tree of nested groups, with engine, environment badge,
  color, host/database and when each was last used. Search by name, host or database; a recent-connections strip;
  collapse state kept in `uiState` (`connections.tree.collapsed`). Drag and drop moves connections and groups in
  one atomic `connections.move` / `groups.reorder`, and puts everything back if the core refuses.
  Keyboard: arrows move, Right/Left expand and collapse, Enter connects, F2 edits or renames, Delete deletes,
  Shift+F10 opens the row's menu. Rows also offer duplicate, move to group, export and delete; groups offer new
  connection, new subgroup, rename and delete. New group, import and export ({brand} connection files, never with
  secrets) are on the welcome view's header, with any `welcomeActions` contributions.
- **Connection form** (create and edit): the engine from `drivers.list`, fields from `DriverInfo.fields` (main and
  advanced), identity (name, group, color, environment, safe-mode level), TLS, SSH hops (1–5, with
  `~/.ssh/config` aliases from `ssh.configHosts`), inline validation, URL paste into the host field or
  "Import from URL" (`connections.parseUrl`), and "Test" (`connections.test`) with each step and hints.
- **Startup** section (database 1.x §7.1, CONN-11 and CONN-12; `components/form/StartupSection.vue`): collapsed, after
  SSH, for every engine, with a one-line summary of what is set ("Startup SQL: 2 statements · Pre-connect: aws").
  - **Startup SQL** in a small SQL editor (the engine's dialect, default keys). The core's startup rule
    (`startupProblems` from `@suite/sql-tools`) runs as the user types; its problems show inline in the words of
    `composables/startup.ts` and keep Save disabled. Blank SQL is sent as `null`.
  - **Run a command before connecting** (`PreConnectFields.vue`): command (Choose… through the platform's file
    dialog), arguments one per input (`ArgumentList.vue`; "Paste a command line…" splits a line with POSIX-style
    quotes and expands nothing, `composables/command-line.ts`), what its output is for (engines without a password
    offer only "Not at all"), timeout, folder and environment variables. Names that look secret are refused, as are
    relative paths and Windows batch files (the core checks it all again). While the output is the password, the
    password field is disabled and a stored password is kept, unused.
  - Saving replaces the stored connection, so both fields travel with every edit (`stores/draft.ts`). Test shows the
    `preConnect` step first (with the program the core found) and the `startup` step after authentication.
- **Secrets are write-only.** A stored secret shows only as a "saved" placeholder; typing replaces it, the clear
  button deletes it (`null`), and an untouched one is not sent. Each secret is "store" or "ask every time"; a weak
  secret store (`app.info`) shows a warning and defaults to "ask". Typed values live in the form's secret bag
  (`composables/secrets.ts`), never in a Pinia store, and are forgotten after saving or closing. A stored hop
  secret whose hop moved is deleted on save (the core keys secrets by hop index).
- **Opening**: progress from `connection.state` (`preConnecting` while the command runs), errors with retry and edit,
  then the shell's stores (`opened`, `setActiveConnection`); or a new window. Cancel, or closing the progress, calls
  `connections.close`, which stops the open in the core (and the command's process tree). A command the user declined
  to run (`PROMPT_CANCELLED` with `data.phase: 'preConnect'`) closes the dialog with a note instead of an error.
- **Prompts**: `setup` listens to `prompt.request` and `prompt.cancelled` and shows the host-key, secret and
  keyboard-interactive dialogs. Every prompt settles: answering, cancelling, closing the dialog, or the core
  cancelling it. A changed host key never reaches a prompt (the core fails with `SSH_HOST_KEY_MISMATCH`).
- **Known hosts** manager: {brand}'s entries (removable) and `~/.ssh/known_hosts` (read-only).
- **Quick connect**: a URL opens the form with an unsaved draft ("Save and connect" confirms); a SQLite file
  opens its saved connection, or saves a new one and opens it.

The feature's dialogs live in `components/ConnectionsOverlay.vue`, mounted by the welcome view and by an empty
status bar item (`connections.overlay`) while a connection is open: the shell has no other place for them.

## Commands

| Command                                            | Args                                                                        | Shortcut    |
| -------------------------------------------------- | --------------------------------------------------------------------------- | ----------- |
| `connections.new`                                  | `{ groupId?: string }`                                                      | ⌘N / Ctrl+N |
| `connections.edit`                                 | `{ connectionId?: string }` (default: active)                               | —           |
| `connections.open`                                 | `{ connectionId: string; newWindow?: boolean }`                             | —           |
| `connections.openInNewWindow`                      | `{ connectionId: string }` (menus)                                          | —           |
| `connections.close`                                | `{ connectionId?: string }` (default: active)                               | —           |
| `connections.quickConnect`                         | `{ url?: string }` (asks when missing)                                      | —           |
| `connections.manageKnownHosts`                     | —                                                                           | —           |
| `connections.duplicate`, `connections.delete`      | `{ connectionId? }` (the active connection without one; delete confirms)    | —           |
| `connections.moveToGroup`                          | `{ connectionId?, groupId? }` (asks for the group's name without `groupId`) | —           |
| `connections.newGroup`                             | `{ parentId? }`                                                             | —           |
| `connections.exportFile`, `connections.importFile` | `{ ids? }` (every connection without), —                                    | —           |

Menus: `app.file` (new, quick connect), `app.connection` (close, known hosts), `welcomeActions` (known hosts,
"Import from other apps…" when `connections.importExternal` exists), `connectionContext` (connect, open in new
window, close when it is this window's connection, edit).

`connections.close` closes the connection's tabs first (each tab type's `canClose` asks about pending edits or an
open transaction; one refusal keeps the connection open), then shows the welcome view and calls
`connections.close` on the core.

## Services used

`useCore()` / `FeatureContext.core` (drivers, connections, groups, ssh, knownHosts, prompts, uiState, app.info),
`useConnectionsStore` (`refresh`, `upsert`, `opened`, `closed`), `useWorkspaceStore().setActiveConnection`,
`DialogService` (confirm, prompt), `ToastService`, `PlatformService` (file dialogs, `newWindow`), and the shell's
registry for rendering `welcomeActions` and `connectionContext` contributions (`composables/menus.ts`).

## Tests

`__tests__/` (Vitest, happy-dom, mock core) and `packages/app/test/browser/connections.spec.ts` (Playwright,
keyboard only, light and dark screenshots in `test-results/`).
