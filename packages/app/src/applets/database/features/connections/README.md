# connections

Everything the user touches to create, organize, test and open saved connections in the database applet, and the
prompt dialogs the core relies on while connecting (WP 1.11).

## What it does

- **Start page** (`welcomeView`; the list of databases since the UI design pass, UI-4a, board NebList;
  `components/WelcomeView.vue` and `components/start/`):
  - **Header** (`CommonPageHeader`): "Databases", "N saved connections." and, with `labs.projects` and a Project in
    the window, how many belong to it; the one main action, Add a database (`connections.new`), and a ··· menu with
    New group, "Bring in from other apps…" (when `connections.importExternal` exists), "Import a {brand} connections
    file…", Export and any `welcomeActions` contributions such as known hosts.
  - **Find a database:** filters by name, host, database, file or environment; while set, every section opens.
  - **The list:** a WAI-ARIA tree. Each Project's linked connections first, under its name (`composables/projects.ts`
    reads `projects.list` and `projects.resolve`, core data only, and follows `projects.changed`); a connection linked
    to several Projects shows under the first. The rest under "Not in a project", in nested groups (those with none of them
    left out there, though Move to group still lists them), then "Not in a group". A row is a dot in the environment's colour (below staging, the connection's own, as the pill does), the name, one line in words
    ("PostgreSQL · Production · through SSH · read-only", read-only from the effective `safeMode`, `'default'` read
    from `safety.defaultLevels`) and when it was last opened; where it points is in its tooltip and accessible name.
    Group headers show their count and a New connection button. Collapse state is kept in `uiState`
    (`connections.tree.collapsed`). Drag and drop moves connections and groups in one atomic `connections.move` /
    `groups.reorder`, and puts everything back if the core refuses; Project headings take no drops. Keyboard: arrows
    move, Right/Left expand and collapse, Enter connects, F2 edits or renames, Delete deletes, Shift+F10 opens the
    row's menu. Rows also offer duplicate, move to group, export and delete; groups offer new connection, new
    subgroup, rename and delete.
  - **Other apps' connections** (`components/start/ImportNotice.vue`, a `CommonNotice`): the apps the import
    feature's `importConnections.detect` command found connections in, and "Bring them in"
    (`connections.importExternal`, at the app when there is one). Once used it stays quiet until another app turns up
    (`uiState` `connections.importNotice.asked`).
  - **Connections agents proposed** (2.84.0; `components/start/ProposalNotices.vue`, also above the first run): a
    quiet card for each connection a coding agent proposed over MCP (`connections.proposals.list`, kept current by
    `connections.proposals.changed`), newest first, naming the agent and where the database is, with Review and
    Dismiss.
  - **First run** (no connections and no groups): one tile per driver from `drivers.list`, opening the form with that
    engine; "Or paste a connection URL" (`connections.parseUrl` fills the form; a password in the URL is set to "Ask
    every time", so it is stored only if the user chooses); the import list; the New connection and command palette
    shortcuts.
- **Connection form** (create and edit), a page of the start page (UI-4a, board NebAdd), not a dialog: opening it
  (`stores/ui.ts` `openForm`) leaves Home and shows the start page in front of the window's connection, which stays
  open; "← Databases" (or "← <name>" when it opened over a connection, which it shows again), Escape, Save and "Save
  and open" close it. The engine from `drivers.list` (four common ones, then "More…"), the name and the main fields
  from `DriverInfo.fields`, SSH behind a setting row (a saved Server to tunnel through, `sshServerId`; its own hops,
  1–5, with `~/.ssh/config` aliases from `ssh.configHosts`; or "Add a server…", command `projects.newServer`),
  the environment with a sentence of what its protection does, and under "More" (`CommonMoreFold`, open while a field
  in it shows an error) the port and advanced fields, TLS, safe mode, group and colour, and Startup. Inline
  validation, URL paste into the host field or "Fill in from a URL" (`connections.parseUrl`), and "Test"
  (`connections.test`) with each step and hints.
- **Startup** section (database 1.x §7.1, CONN-11 and CONN-12; `components/form/StartupSection.vue`): collapsed, under
  the form's "More", for every engine, with a one-line summary of what is set ("Startup SQL: 2 statements · Pre-connect: aws").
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
- **Home's row** (`composables/home.ts`, UI design pass §3): how many saved databases the window's Project links, from
  `projects.list` and `projects.resolve` (`composables/projects.ts`), never the projects feature.
- **Known hosts** manager: {brand}'s entries (removable) and `~/.ssh/known_hosts` (read-only).
- **Quick connect**: a URL opens the form with an unsaved draft ("Save and open" confirms); a SQLite file opens its
  saved connection, or saves a new one and opens it.

The feature's dialogs (not the form) live in `components/ConnectionsOverlay.vue`, mounted by the welcome view and by an empty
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

The hand-off `database.newConnection` (server observability, contract 2.64.0) opens the same empty form for
{applet.monitor}'s "Add a connection", and nothing else.

The hand-off `database.connectionFromEnv` (B7, contract 2.72.0; `composables/env-fill.ts`) opens the form filled from a
site's `.env`, from the site's ··· menu or its Project environment's Site row. The core reads the file
(`connections.fromEnv`) and keeps the password: the password field says "From .env" (or a password can be typed
instead), and Test and Save send `passwordFrom`, never a password. A notice says where the form came from, names each
field left blank and why, and, once the core says `.env` changed since (`envChanged`), offers to fill it again. Saved, the
connection joins the site's Project environment. Nothing is saved until Save.

The hand-off `database.createConnectionFromEnv` (contract 2.84.0, workflow 5) does the same from the root `.env` of the
envelope's Project (`connections.fromEnv { projectId }`), from the Project page's `.env` notice ("Add as a connection").
The form is named after the Project; saved, the connection joins the Project's Local environment (else its first that
isn't production). Without a Project it does nothing.

Review on a proposed connection (2.84.0; `composables/proposals.ts`) opens the form filled from it the same way: the
core holds the agent's password, the password field says "Password from <agent>" (or a password can be typed instead),
and Test and Save send `passwordFrom: { kind: 'proposal' }`. A notice says who suggested it; once the core says the
proposal is gone (`proposalGone`), it says so and the field takes a typed password. Saved, the connection joins the
agent's Project environment and the proposal ends. Nothing is saved until Save.

Menus: `app.file` (new, quick connect), `app.connection` (close, known hosts), `welcomeActions` (known hosts),
`connectionContext` (connect, open in new window, close when it is this window's connection, edit).

Commands it runs and doesn't own (each only when it exists): `connections.importExternal`, `importConnections.detect`,
`query.newTab`, `openAnything.show`, `projects.showOverview`.

`connections.close` closes the connection's tabs first (each tab type's `canClose` asks about pending edits or an
open transaction; one refusal keeps the connection open), then shows the welcome view and calls
`connections.close` on the core.

## Services used

`useCore()` / `FeatureContext.core` (drivers, connections, groups, ssh, servers, knownHosts, prompts, uiState, app.info),
`useConnectionsStore` (`refresh`, `upsert`, `opened`, `closed`), `useWorkspaceStore().setActiveConnection`,
`DialogService` (confirm, prompt), `ToastService`, `PlatformService` (file dialogs, `newWindow`), and the shell's
registry for rendering `welcomeActions` and `connectionContext` contributions (`composables/menus.ts`).

## Tests

`__tests__/` (Vitest, happy-dom, mock core; `start-page.test.ts` and `layout.test.ts` for the start page),
`packages/app/test/browser/connections.spec.ts` and `start-page.spec.ts` (Playwright), and the e2e page object
`e2e/pages/welcome.ts`.
