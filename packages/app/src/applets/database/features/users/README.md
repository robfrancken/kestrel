# Users & roles (`users`, WP 5.11)

The server's accounts and what they may do: one **Users & roles** tab per connection, offered when the driver lists accounts (`connection.capabilities.features` has `principals`; SQLite has none). Changing them needs `securityDdl`; without it the tab lists and says so. Every change is staged first, reviewed as the exact statements, and applied in one batch through the safety gate.

## Layout

- **Toolbar:** search, All / Users / Roles, "Show built-in roles", New user, New role, From template…, Refresh and the one primary action, **Review changes (n)**.
- **Lines** under it say what the list leaves out: the privilege that limits it to the connection's own account (`DbPrincipalList.limitedBy`), a cut list, a driver that can't change accounts.
- **Account list** (`components/PrincipalList.vue`): a virtualised listbox. The connection's own account says **You**; an account with staged changes says **Changed**.
- **Detail** (`components/PrincipalDetail.vue`), in four views:
  - **Attributes** (`AttributesForm.vue`): the fields the driver declares (`capabilities.security.attributes`), Can log in, and Set password…, Rename… and Drop…. The connection's own account can't be renamed or dropped (the core refuses other lock-outs at review, `ownAccount`).
  - **Membership** (`MembershipEditor.vue`): the roles it belongs to with ADMIN / INHERIT / SET where the driver has them, and a role's members.
  - **Settings** (`ConfigEditor.vue`, Postgres): the role's own settings, set or reset.
  - **Privileges** (`PrivilegeMatrix.vue`, `composables/matrix.ts`): a grid of one row per target (database, schema, everything in the schema, each table, view and sequence) and one cell per privilege the driver lists for that level. A cell says its state in words and a mark: granted ✓, can grant ✓+, through a role (✓) with the role named, will be granted +, will be revoked −. Opened on an object (`users.privileges`), it shows that object by account. The grants come from one database-scoped `users.privileges` call; a database switch with grants staged elsewhere asks first, because one batch runs in one database.
- **Changes tray** (`ChangesTray.vue`): each staged change in words, removable one by one, or Discard all.
- **From template…** (`TemplateDialog.vue`, `composables/templates.ts`): the driver's templates (`capabilities.security.templates`). A preset ("Read-only app user", "Read/write app user", "Migration user") creates a login account with a name, a host where accounts have one, and a password. A bundle ("Backup admin", …) grants to the account selected in the list. The grants land in the scope the privileges view shows (its database, and on Postgres its schema), staged one per matrix cell, so the matrix shows them and toggling one unstages it. Nothing runs before the review. A preset that grants on every object in a schema says that objects created later aren't covered.

## Changes and passwords

`composables/changes.ts` keeps the staged changes keyed by what they change, so a second edit replaces the first and undoing an edit unstages it. `operationsOf` turns them into `SecurityOperation`s in the order the server needs (create, alter, grant roles, grant, settings, passwords, revoke, revoke roles, drop), merging grants.

A new password lives only in the tab's secret box (`composables/secrets.ts`): a staged change holds an id, never the password, so it is never in the tab's saved payload, the store, the tray or the page. It is read only when the operations are sent and goes when the changes are applied, discarded or the tab closes. The review, the copied SQL, the console log and every error show `PASSWORD_MASK` (`<password>`), which isn't SQL; a copied script starts with a comment saying so. The password dialog can generate 24 random characters (`crypto.getRandomValues`) and copy them through the shell's clipboard.

## Review and apply

`components/ReviewDialog.vue` runs `users.preview` and shows the statements, the warnings and whether the batch is one transaction. Apply (`composables/apply.ts`) runs `users.apply`; when the core asks, the safety feature's dialog confirms it under origin `admin` (a revoke, a narrowing alter, a rename, a password change or a drop asks for the typed name on production, reason `revokesAccess`). A failure keeps the dialog open, says how many statements stayed applied outside a transaction, and takes those changes off the tray. A refusal the core names (`ownAccount`, `oneDatabase`, `tooManyStatements`, `hasDependents`, a missing privilege, a read-only connection) is said in words.

Server text (account names, hosts, settings, warnings, the statements) is someone else's: text only, never markup, with bidi and control characters shown as escapes (`#app/shared/controls`).

## Keyboard

| Where  | Key                                   | Does                                                        |
| ------ | ------------------------------------- | ----------------------------------------------------------- |
| Tab    | ⌘R / Ctrl+R, F5 (`users.refresh`)     | Refresh the accounts                                        |
| Tab    | ⌘S / Ctrl+S (`users.review`)          | Review the staged changes                                   |
| List   | ↑ ↓, Page Up/Down, Home, End, letters | Move, or jump to the next name starting with what was typed |
| List   | Enter                                 | Move focus into the details (Escape comes back)             |
| List   | Delete, ⌘⌫ / Ctrl+Backspace           | Drop the account (asks first)                               |
| Matrix | arrows, Page Up/Down                  | Move; Shift+arrows select                                   |
| Matrix | Home / End, ⌘Home / ⌘End              | The row's start (its header) or end / the first or last row |
| Matrix | Space                                 | Grant or revoke the cell, or every selected cell            |
| Matrix | Shift+Space                           | Add or take away the grant option                           |
| Matrix | ⌘A / Ctrl+A                           | Select every cell                                           |
| Matrix | Enter on a row header                 | Open that object by account, or that account                |
| Matrix | Escape                                | Clear the selection, then back to the list                  |

## Commands

`users.open { connectionId?, principal?, object? }` (palette, Connection menu, the connection's context menu), `users.privileges` (an object's context menu), `users.refresh` (and `refreshF5`), `users.review`, `users.newUser`, `users.newRole`, `users.fromTemplate`.

## Tests

`pnpm test:unit packages/app/src/applets/database/features/users`; browser specs `packages/app/test/browser/users.spec.ts` and `a11y/keyboard-users.spec.ts`, and the `users and roles` screen in `a11y/screens.ts`. The e2e spec (`e2e/specs/users.spec.ts`, page object `e2e/pages/users.ts`) runs in the daily dev run against the Docker Postgres and MySQL servers.
