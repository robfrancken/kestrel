# Saved-path grants (ROB-121) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** plan only. It needs the coordinator's OK, and the contract change in §3 must merge (its own `contracts:` PR) before Task 1 starts.

**Goal:** The core opens a saved file or folder only for the use the user chose it for in one of main's dialogs. It runs a saved program only after the user approved that program in main's native dialog.

**Architecture:** There are two mechanisms, one per kind of risk.

- **Files and folders the core opens** (a SQLite database, TLS and SSH keys, a Project or code-run folder) get durable grants. Each grant is tagged by purpose (`database`, `key`, `project`). Main's dialogs create them; the renderer passes `grant: '<purpose>'`. They are stored in a core-only table and matched like the SQL file grants (`files/grants.ts`: real path when chosen, or same name in the same folder by identity). The core checks them where it uses the path, not where it saves it.
- **Programs the core runs** (transfer tools, the PHP binary, the editor command) get the run approval that pre-connect commands already have. Main shows a native dialog with the exact program before its first run. The core stores the approval as a hash.

Existing users' saved files are grandfathered once, at first start.

**Tech stack:** Electron main (dialogs, parent port, `showMessageBox`), core (Node, better-sqlite3 store, SQL migrations), Vue renderer (`@suite/ui-kit` `Common*`), Vitest.

**Spec:** `docs/superpowers/briefs/saved-path-grants.md` (ROB-121). Background: `docs/superpowers/specs/2026-09-30-suite/02-contracts.md` §5.i and §5.j, and the #78 and #102 designs in `packages/core/src/files/{grants,path-grants}.ts`.

---

## 1. Inventory

Paths are relative to the repo root. "Picker" is the renderer control that chooses the path today. None of these passes `grant`, and every one of these paths can also be typed or set some other way.

### 1.1 Connections (`packages/contracts/src/connections.ts`)

| Field | Set by | Picker today | What the core does | Where |
|---|---|---|---|---|
| `file` (SQLite) | `connections.save`, `.duplicate`, `.importFile`, `.external.import`; `quickConnect` (prompt, OS file open, Restore's "Open as a connection"); URL paste | `FileInput.vue` via `DriverFields.vue:81-89` (open dialog, typeable) | **Opens** it as a database. **Creates** it when `options.create` is on (`driver-sqlite/src/worker/worker.ts:30-42`). Backup **reads** it, and restore **overwrites** it (temp file, rename, deletes `-wal`/`-shm`). | `runtime/params.ts:56`; `transfer/backup/index.ts:40-48`, `backup/sqlite.ts:29`; `transfer/restore/index.ts:80-94`, `restore/sqlite.ts:14-47` |
| `ssl.caFile`, `.certFile`, `.keyFile` | save, duplicate, importFile, all four importers | `FileInput.vue` via `TlsSection.vue:13,34-39` | **Reads** the contents when `ssl.mode !== 'disable'` and passes them to the driver. Passes the **paths** to the dump tools (`PGSSL*` env; MySQL option file `ssl-*`). | `runtime/params.ts:35-46`, `connection-manager.ts:103`; `runtime/test-connection.ts:219-230`; `transfer/tools/secrets.ts:17-19,55-57` |
| `ssh.hops[].keyFile` | save, duplicate, importFile, all four importers | `FileInput.vue` via `SshHopRow.vue:144-152` | **Reads** it as a private key. `expandPath` handles `~` and `%` tokens; a relative path is joined to home. | `runtime/tunnel.ts:114`, `ssh/src/config/resolve.ts:170` |
| `socketPath` | save, URL (pg, mysql), importers (TablePlus, Beekeeper, Sequel Ace) | `FileInput.vue` (MySQL advanced field; Postgres has none) | **Connects** to it: MySQL `socketPath`, Postgres socket folder. Passes it to the dump tools (`--host=`, `socket=`). It bypasses the egress gate. | `runtime/params.ts:48-52`; `driver-mysql/src/connect.ts:89`; `driver-postgres/src/connect.ts:47`; `connection-manager.ts:404-431` |
| `preConnect.command`, `.cwd` | save, duplicate. importFile, external import and parseUrl strip it. | `PreConnectFields.vue:40-48` (open and directory dialogs, typeable) | **Executes** the program in `cwd` with no shell. **Already approved** in main's native dialog (`main.confirmCommand`), keyed by `invocationHash`. | `runtime/pre-connect/{command,confirm,run}.ts` |

### 1.2 Servers, settings, Projects and code

| Field | Set by | Picker today | What the core does | Where |
|---|---|---|---|---|
| `servers.keyPath`, `jumpHosts[].keyFile` | `servers.create`, `.update` | None: a plain `CommonInput` (`ServerFormDialog.vue:194-202`, `JumpHostRow.vue:117-125`) | **Reads** it as a private key for `servers.test`, the code applet's server runner and the egress ledger | `servers/service.ts:60-71,92-107` |
| `transfer.toolPaths[name]` | `settings.set`; Settings → Import/Export (`RecordControl`); **settings import file** | "Set path…" (`transfer/composables/tools.ts:83-97`, open dialog) | **Executes** it: `--version` whenever the Backup or Restore dialog opens (`transfer.tools`), then the dump or restore job. The **database password** goes to it. | `transfer/tools/detect.ts:94-103,176-183`; `status.ts:67-109`; `tools/run.ts:67-71` |
| `code.phpBinary` (setting; not in the brief, same class) | `settings.set`; settings import file | None (typed) | **Executes** it: `-r 'echo PHP_VERSION;'` on detect, and every local run | `applets/code/php.ts:53-84`; `runners/local.ts:65-80` |
| `shell.editorCommand` (setting; not in the brief, same class) | `settings.set`; settings import file | None (typed) | **Executes** the template as argv, detached | `editor/open.ts:149-166` |
| Project `rootPath` | `projects.create`, `.update({patch:{rootPath}})` (Locate); `projects.detect` takes one | `pickFolder` (`features/projects/composables/actions.ts:27-31`, directory dialog) | **Reads** `composer.json`, `package.json`, `.env` DB keys and `.git` (following `gitdir:` anywhere). **Writes** the project file and shared scratchpads in the project folder (`.<executableName>/project.json`, `.<executableName>/code/*.php`). **Watches** the folder. Code runs use it as cwd. | `projects/service.ts:95-114,264-344`; `projects/detect.ts:128-143`; `projects/file.ts:81-102` |
| `code.detect({ path })`, `code.run` target `{ kind: 'local', path }` | `code.pickFolder` (directory dialog); **workspace state** (`applets.code.data`, any string, restored on start) | `run.ts:67-74,111-118` | **Executes** php with `cwd` = folder, and the loader **requires** `<folder>/vendor/autoload.php` and `bootstrap/app.php`. That runs the folder's own code. Runs `docker compose config` in the folder. | `applets/code/targets.ts:150-158`; `code/detect.ts:16-23`; `code/docker.ts:30-66` |

### 1.3 Gaps found that this plan does not fix

These are listed for the coordinator; see §2.12.

- SQLite `ATTACH '<any path>'` and `VACUUM INTO '<any path>'` run from user SQL (`worker.ts:71`). With any SQLite connection open, the renderer can open, create or write any file. This makes `database` grants moot until it is gated.
- `projects.detect` follows a `.git` file's `gitdir:` pointer anywhere (`detect.ts:89-125`) and reads `HEAD` and `config` there.

---

## 2. Design

### 2.1 Threat model

A compromised renderer can call any RPC method with any parameters. It can also open main's dialogs with any options, including `grant`. It cannot answer a dialog, post on the parent port, or call `main.*`.

- **Files.** A file grant proves that the user picked that file in a dialog that said what it was for. The core then uses it for that purpose only. Main sets the dialog's own purpose wording (§2.8), so a renderer can't present a key picker as a CSV picker.
- **Programs.** An approval proves that the user saw the exact program and chose Run.
- **Imports.** Nothing a file or the renderer supplies becomes a grant by being imported (§2.6). That closes the laundering route "create a record with an unchosen path → export → import".

### 2.2 Grant kinds

| Kind | What it allows | Granted by | Lasts | Required by |
|---|---|---|---|---|
| `sql` (#78, unchanged) | sqlFiles.* | `.sql`-only dialogs, OS open of `.sql` | 90 days from last use | `sqlFiles.*` |
| `read` (#102) | read a file whose content reaches a database or the renderer | open dialog, `grant: true` | 1 hour, memory | `transfer.csvPreview`, `.importCsv`, `.runSqlFile`, `.restore` (non-SQLite), `themes.import` |
| **`import`** (new; split from `read`) | read a file the core parses into connections. The renderer never sees its bytes, and it can hold other apps' credentials. | open dialog, `grant: 'import'` | 1 hour, memory | `connections.importFile`, `connections.external.read` |
| `write`, `folder` (#102, unchanged) | write the chosen path; create files in the chosen folder | save / directory dialog, `grant: true` | 1 hour, memory | as today |
| **`database`** (new) | open, create, back up and restore over a SQLite database file | open or save dialog, `grant: 'database'`; OS open of `.sqlite`, `.sqlite3`, `.db`, `.db3` | durable (§2.4) | connection open and test, SQLite backup and restore, and `transfer.restore`'s backup file when the target is SQLite |
| **`key`** (new) | read a TLS CA, certificate or key, or an SSH private key, to authenticate. The renderer never sees it. | open dialog, `grant: 'key'` | durable | connection open and test, dump tools' TLS paths, server SSH sessions |
| **`project`** (new) | read, watch and write its project folder (`.<executableName>/`) in a folder, and run code there | directory dialog, `grant: 'project'` | durable | `projects.detect`, `.create`, `.update` (rootPath); `code.detect({ path })`; `code.run` and `code.apply` with a local folder target |

Each kind serves only its own methods. That fixes the #102 finding: Beekeeper's `app.db` picked in Import from other tools (`import`) can't be restored or previewed (`read`/`database`).

### 2.3 Programs

The current pre-connect check stays as it is. It already shows the program, its arguments, folder and variables, and approves that exact invocation.

Transfer tools, `code.phpBinary` and `shell.editorCommand` get the same treatment. **The first time the core would run a configured program (one the user set, not one it found on `PATH` or in the usual install folders), it asks main.** Main shows a native box:

- **Title:** "Run a program?"
- **Message:** "{brand} will run this program as pg_dump, for backups." The other roles read "as the restore tool", "as PHP, for code runs" and "as your editor".
- **Detail:** the quoted absolute program path. For the editor, also its arguments template.
- **Buttons:** Run and Cancel, with Cancel the default. Text is escaped as in `confirm-command.ts`.

Choosing Run stores `sha256(JSON(['program', use, name, program, args]))`. A changed path asks again; an unchanged one never does.

**The tool picker grants nothing.** Program paths come from settings that a settings-import file sets. Package managers also repoint links on upgrade (Homebrew `bin/pg_dump` → `Cellar/<version>/…`; Postgres.app `Versions/latest`). A real-path grant would break on every upgrade. The approval is keyed by the configured absolute path, and a renderer can't repoint a link. So the approval holds across upgrades and shows exactly what runs.

`transfer.tools` runs `--version` when the Backup or Restore dialog opens, so that is where the box appears, right after "Set path…". A Cancel shows the tool as not approved (the existing `TOOL_NOT_FOUND`-style status message, with a "Run a program?" hint) and runs nothing.

### 2.4 Storage, keys and identity

The durable grants go in a new core-only table. No RPC method writes it (`009-saved-path-grants.sql`):

```sql
CREATE TABLE saved_path_grants (
  kind TEXT NOT NULL,        -- database | key | project
  path TEXT NOT NULL,        -- real path when chosen (links resolved)
  name TEXT NOT NULL,        -- basename(path), for lookups
  chosen TEXT NOT NULL,      -- the absolute path as picked (path.resolve), for the no-I/O pre-check and the sweep
  folder_id TEXT,            -- identity of path's folder (files/identity.ts)
  chosen_at TEXT NOT NULL,
  PRIMARY KEY (kind, path)
) STRICT;
```

- **Matching.** Same as `sql`: `chosenPathOf` when granted, then `matchChosen(real, named)` when required. The real path is the same, or there is the same name in a folder with the same identity. A link changed later can't widen a grant.
- **Before any I/O.** The requested path must also match a grant's `chosen` or `path` textually (case-folded on macOS and Windows), so a never-granted UNC or `/net/…` path touches nothing. This is the follow-up task's pre-check. Reuse its helper if it has landed; otherwise add it to `files/saved-grants.ts`.
- **Not per record.** One pick of `~/.ssh/id_work` as `key` serves every connection and server that holds that path. Duplicating a connection keeps working, and re-picking a shared key after an import is done once.
- **Lifetime.** A grant lasts while a saved record holds its path for its kind. At start, the core drops grants that nothing holds and that were chosen over an hour ago. The hour covers a pick that hasn't been saved yet.
  - "Holds" is compared textually against `chosen`/`path`, after `~` expansion. That needs no I/O at start.
  - The holders are: connections (`file` for `database`; TLS files and hop keys for `key`); servers (`keyPath` and jump-host keys for `key`); Projects (`rootPath`); and the window workspaces' code folder targets (`project`).
- **App folders.** Every `require` first runs `resolveFile`, which refuses paths inside the app's data, temp, logs and install folders. That holds even for a granted path, as today.

### 2.5 Where the core checks

Checks happen at use, because records reach the store in many ways (§2.6). Each refusal is INVALID_INPUT `notChosen`. The message names the file. The hint says where to choose it again.

- **Connections.** Add `requireConnectionFiles(config, grants)`. It returns the config with every path **it will use** replaced by its checked real path:
  - `file`, except `:memory:` and `''`;
  - the TLS files when `ssl.mode !== 'disable'`;
  - hop `keyFile`s when SSH is on.

  It expands `~` the way the driver and the ssh package do, and refuses relative paths and `%` tokens (`notChosen`: pickers never produce them). It runs once per open or test, before `buildConnectParams`, the tunnel and `toolEndpoint`. It also runs in SQLite backup and restore. A leftover path in a field that isn't used never blocks anything.
- **Servers.** `requireHopKeys(hops, grants)` is shared with connections and called in `servers/service.ts` `hopsOf`. Keys that `~/.ssh/config` `IdentityFile` entries and the default keys name are still the ssh package's own lookup, as with the `ssh` CLI.
- **Projects.** Checked on entry, in `detect`, `create` and `update` with `rootPath`: after `normalRoot`, before `existingFolder`. A stored `rootPath` is trusted after that, because only those methods (and installs from before this change) write it, and no importer creates Projects.
- **Code.** `code.detect({ path })` and an explicit local folder target (`targets.ts:150-158`, so also `code.apply`'s re-plan) require `project`. The global scratchpad folder (`<tempDir>/code-global`) and a Project environment's root are the core's own and need nothing.

### 2.6 Imports, duplicates, URLs and OS opens

| Route | What happens |
|---|---|
| `connections.importFile`, `connections.external.import` (the four importers), URL paste, the quick-connect prompt | The record keeps its paths as text, and **nothing is granted**. The first connect is refused with "id_work wasn't chosen in {brand}" and the hint "Edit the connection and choose it with Browse…". One pick of each file fixes every connection that holds it. |
| `connections.duplicate` | Same paths, so the same grants. Nothing to do. |
| OS open of `.sqlite`/`.sqlite3`/`.db`/`.db3` (file association, argv, `open-file`) | Main grants `database` before forwarding, exactly as it grants `sql` for `.sql` today. `quickConnect` then saves and connects. |
| Restore → "Open as a connection" | For a SQLite target, the Restore dialog's file picker asks `grant: 'database'`, because the backup is itself a database file. `transfer.restore` with a SQLite target requires `database`, so both "Replace" and "Open" work from one pick. |
| Settings import file (`toolPaths`, `phpBinary`, `editorCommand`) | Saved as today. Each new program asks before its first run (§2.3). |
| Workspace restore (code folder tab) | The tab keeps its folder. Its grant survives restarts while a tab holds it. A tab restored from before this change asks for the folder again (§2.9). |
| Sync | None exists. Project files carry no paths (`ProjectFileSchema`). |

### 2.7 When a file moves

- A grant names the real path at choice time, plus the same name in a folder with the same identity. A file replaced at the same path stays granted, as with `sql`.
- A moved file leaves the record's path stale. The open fails with the driver's existing "not found" error. The user picks the new location in the form, which grants it. The old grant goes at the next start.
- A renamed folder whose identity is unchanged still matches through `matchChosen`, but the record's text path is stale. The fix is the same re-pick.

### 2.8 Pickers

- **`FileInput.vue`** moves to `packages/app/src/shared/components/FileInput.vue`, because the server form needs it too and features don't import each other. It gains:
  - `grant?: 'database' | 'key'`, passed to `openFile`;
  - `newFile?: boolean`, which adds a "New…" button that calls `saveFile({ grant })`.

  Users:
  - `DriverFields`: `file` uses `grant: 'database'`, plus `newFile` when the field's `fileMode` is `'openOrCreate'`. New… also sets `options.create` to `'true'`. `socketPath` gets no grant (§2.11).
  - `TlsSection` and `SshHopRow`: `grant: 'key'`.
  - `ServerFormDialog` (`keyPath`) and `JumpHostRow` (`keyFile`): they switch from `CommonInput` to `FileInput` with `grant: 'key'`.
- **Project folder** (`pickFolder`) and **code "Local folder…"** (`code.pickFolder`) use `openDirectory({ grant: 'project' })`.
- **Connections import dialogs** use `grant: 'import'`: `connections/actions.ts:53-57` and `ImportWizard.vue:57`.
- **Transfer `PathInput`** gains a `grant` prop. Restore passes `'database'` for SQLite targets and `true` otherwise.
- **Unchanged:** the pre-connect pickers and the tool "Set path…", because programs are approved at run.
- **Main's wording.**
  - For a `key` dialog, main opens it in `~/.ssh` when that folder exists and shows hidden files. That is main's choice; a granting dialog ignores the renderer's `defaultPath` (follow-up task #4).
  - For `key`, `database` and `project`, main sets the dialog's `message` (macOS) and `title` (others) from its own strings: "Choose a key file for {brand} to sign in with", "Choose a database file for {brand} to open" and "Choose a folder for {brand} to work in". The renderer's title is ignored.

### 2.9 After upgrade

**Grandfather files once; programs ask once.**

- **Files.** On the first start after the upgrade, the core grants every path that saved connections and servers hold, for its kind. It uses `chosenPathOf` with links resolved now.
  - It skips UNC, device and `/net`/`/Network` paths (these need a re-pick) and paths that can't be resolved.
  - Asking again instead would break every SQLite, TLS and SSH-key connection at once, with no evidence that any of them is bad. Before the upgrade the core opened all of them anyway, so grandfathering loses nothing.
  - The seed runs once, keyed by a marker row (`saved_path_seed`) that the migration inserts. At the start, before any call is served, the store's `snapshotSeed(entries)` moves the seed's (kind, path) list into `saved_path_seed_pending` and deletes the marker, in one transaction; a record saved after that is never seeded, also when the seed is interrupted. **It is not keyed by `uiState`**, which the renderer can write (`uiState.set`); a renderer that reset that marker could launder planted paths into grants. `migrateConfirmTags` uses `uiState` safely only because re-running it can only raise safety.
- **Projects** are trusted from the store (§2.5) and need no seed. **Code folder tabs** are window state, not records, so they ask again: a Run says "choose the folder again".
- **Programs** that are configured ask once at first run. Most users have none configured (auto-detect). One box per configured program is cheap, and it reviews anything a settings import put there. The existing pre-connect approvals carry over as they are.

### 2.10 What the user sees before a new binary runs

- **Pre-connect command:** unchanged. Main's box lists the program, each argument, the folder and each variable. It refuses anything too long to review.
- **Tools, PHP and editor:** main's "Run a program?" box (§2.3), on the asking window. Auto-detected programs run as today, without asking: the core found them on `PATH` or in standard install folders.

### 2.11 Socket paths: a destination, not a file

The core never reads a socket as a file. It speaks the driver's protocol to it, like `host:port`, which the renderer already chooses freely. So a socket gets no grant. It does get one check, in `requireConnectionFiles`:

- POSIX needs an absolute path not under `/net` or `/Network`.
- Windows needs a local pipe (`\\.\pipe\<name>`).
- Anything else is INVALID_INPUT ("The socket path must be a local socket or pipe"), refused before any I/O. There is no new `data.reason`, so no contract change. A `\\host\pipe\x` would make `net.connect` open SMB and leak the user's NTLM hash. Postgres's `/socket-folder` host is covered by the same check.

### 2.12 Not in this plan (recommend separate tasks)

1. **SQLite `ATTACH` and `VACUUM INTO`** (§1.3). They live in `driver-sqlite` and the SQL safety gate, which is another lane. Option (a): refuse the statements outright through the safety gate (classify them as a new non-runnable class). Option (b): allow `ATTACH '<literal>'` only for a `database`-granted file and `VACUUM INTO '<literal>'` only for a `write` grant. Recommend (a) now and (b) later if users ask. Until then, `database` grants stop a saved path, not SQL.
2. **`.git` `gitdir:` outside the root.** It only reads the branch and remote URL, and worktrees legitimately point elsewhere. Accept and document; no task.

---

## 3. Contract changes: stop here

All of these are additive, so `CONTRACT_VERSION` goes 2.9.0 → **2.10.0**. They go in one `contracts:` PR first (02-contracts §12): `packages/contracts`, `packages/mock-core` (its dialogs and `main.*` stubs), the spec's §5.k entry and §10 Preload API.

1. **`ui.ts` `PreloadApi.dialogs`.** `grant` becomes more than a boolean, because the renderer must say what the pick is for and main can't infer it.
   ```ts
   openFile(opts: { …; grant?: boolean | 'import' | 'database' | 'key' }): Promise<string[] | null>; // true: read
   saveFile(opts: { …; grant?: boolean | 'database' }): Promise<string | null>;                     // true: write
   openDirectory(opts: { title?: string; grant?: boolean | 'project' }): Promise<string | null>;   // true: folder
   ```
   The comment at 37-39 is rewritten to say what each value grants and that main words purpose dialogs itself.
2. **`main.ts`: new `main.confirmProgram`.** `confirmCommand` is pre-connect-shaped (connection and destination are required, and its hash covers per-run arguments).
   ```ts
   'main.confirmProgram': method(
     z.object({
       windowId: z.string().nullable(),
       use: z.enum(['dumpTool', 'restoreTool', 'php', 'editor']), // main words the box from this
       name: z.string().max(100),          // e.g. 'pg_dump'; '' for php and editor
       program: z.string(),                // the resolved absolute path
       args: z.array(z.string()).max(40),  // editor: [template]; [] otherwise
     }),
     z.object({ confirmed: z.boolean() }),
     '2.10',
   ),
   ```
3. **`sql-files.ts` `SQL_FILE_INVALID_REASONS` doc.** This is doc only; no new reason. `notChosen` now also comes from connection open and test, server SSH, SQLite backup and restore, `projects.detect`/`.create`/`.update`, `code.detect`/`.run`/`.apply`. `connections.importFile` and `.external.read` need `grant: 'import'`, and `transfer.restore` to a SQLite target needs `'database'`.

No record fields change. No method params change. `ToolStatus` doesn't change: an unapproved tool reports through its existing `error` text. The main↔core `file-grant` message gains `import | database | key | project`. That message lives in `apps/desktop/src/shared/handshake.ts` and `packages/core/src/server/ports.ts`, not in contracts.

---

## 4. Lane and order

**Order:**

1. The contracts PR (§3).
2. Follow-up task `path-grants-followups`. It edits `path-grants.ts`, `grants.ts`, `paths.ts` and `dialogs.ts`, which Tasks 2, 3 and 8 also edit. Merge it first and branch from `dev` after both.

**Owns:**
- `packages/core/src/{files,programs}/**`
- `packages/core/src/store/**`: migration 009, the repos, the memory twin, types.
- `packages/core/src/server/ports.ts` and `start.ts`.
- `packages/core/src/runtime/{connection-files,params,connection-manager,test-connection,tunnel}.ts` and `runtime/pre-connect/confirm.ts`.
- `packages/core/src/servers/service.ts`.
- `packages/core/src/transfer/{tools,backup,restore}/**`.
- `packages/core/src/projects/service.ts`.
- `packages/core/src/applets/code/{php,detect,targets}.ts` and `handlers/detect.ts`.
- `packages/core/src/editor/open.ts`.
- `packages/core/src/handlers/{connections.store,connections.external,transfer,settings}.ts`.
- `apps/desktop/src/main/{dialogs,dialog-options,file-grants,open-requests,confirm-command,confirm-program,main-rpc,index}.ts`, `shared/{handshake,validate}.ts` and `main/locales/en.json`.
- In `packages/app`:
  - `shared/components/FileInput.vue` (moved), `shell/locales/en.json`;
  - the connection form (`DriverFields`, `TlsSection`, `SshHopRow`) and `connections/actions.ts`;
  - `ImportWizard.vue`;
  - transfer `PathInput.vue` and `RestoreDialog.vue`;
  - projects `actions.ts`, `ServerFormDialog.vue` and `JumpHostRow.vue`;
  - code `run.ts`;
  - those features' locales.
- The tests of all of these.

**Not:** `packages/contracts`, `packages/ssh`, the driver packages, the SQL safety gate.

---

## Global Constraints

- `docs/superpowers/` is read-only. Never write the product or an applet name: code uses `withBrand`, and text uses `{brand}`.
- Renderer: `Common*` wrappers only. Every new control has a `data-testid`. All text goes in the feature's `locales/en.json`, or in `shell/locales/en.json` for `shared/components`. Main's text goes in `apps/desktop/src/main/locales/en.json`.
- Grants and approvals come only from main: dialogs, OS opens, `main.confirmProgram`. No RPC method writes `saved_path_grants`, `saved_path_seed` or `program_approvals`.
- Never read, log or put in an error a key's content. Error messages name a file by its base name only, as `invalidFile` does today.
- No I/O on a requested path before a grant could match it textually. Network and device paths are refused before any file-system call.
- Tests: run only the files you write or change, with `pnpm test:unit <path>`. The full checks run on `dev`.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. The PR title is `fix(core): saved paths only where the user chose them`.

## Review Focus

1. **Upgrade keeps working.** An existing SQLite, TLS or SSH-key connection connects on the first start after the upgrade. That includes a `~/…` path and one under a linked folder (macOS `/tmp` → `/private/tmp`). Covered by Task 2: `seed grants connections' and servers' paths once`.
2. **Imported key.** An imported connection whose key was never picked is refused with the file's name and the re-pick hint. After one pick, a second imported connection with the same key connects. Covered by Task 4.
3. **Unused leftovers.** A leftover `caFile` with `ssl.mode: 'disable'`, or a `keyFile` with SSH off, never blocks a connect. Covered by Task 4.
4. **Package-manager upgrade.** A configured tool behind a link whose target changes (Homebrew upgrade) runs without asking again. A changed configured path asks again. Covered by Task 7.
5. **Network paths.** A Windows `\\host\pipe\x` socket, or a UNC or `/net/…` key path, is refused without any `fs` or `net` call. Covered by Task 2 (`require`) and Task 4 (socket).

---

## Tasks

Each task: write the failing test, run it, implement, run it again, commit.

### Task 1: Store (grants table, seed marker, program approvals)

**Files:**
- Create: `packages/core/src/store/migrations/009-saved-path-grants.sql`, `packages/core/src/store/sqlite/saved-path-grants.ts`
- Rename: `store/sqlite/pre-connect-approvals.ts` → `store/sqlite/program-approvals.ts`
- Modify: `store/types.ts`, `store/sqlite/index.ts`, `store/memory.ts`, `runtime/pre-connect/confirm.ts` (renamed store member only)
- Test: `packages/core/test/store/saved-path-grants.test.ts`, rename `test/store/pre-connect-approvals.test.ts` → `program-approvals.test.ts`

**Interfaces (produces):**
```ts
export type SavedPathKind = 'database' | 'key' | 'project';
export interface SavedPathGrant { kind: SavedPathKind; path: string; chosen: string; folderId: string | null; chosenAt: string }
// AppStore
savedPathGrants: {
  named(kind: SavedPathKind, name: string): SavedPathGrant[];
  all(): SavedPathGrant[];
  put(grant: SavedPathGrant): void;               // upsert on (kind, path)
  remove(kind: SavedPathKind, path: string): void;
  snapshotSeed(entries: readonly { kind: SavedPathKind; path: string }[]): boolean;  // true once: entries → saved_path_seed_pending, deletes the saved_path_seed row, one transaction
  pendingSeed(): { kind: SavedPathKind; path: string }[];
  removePendingSeed(kind: SavedPathKind, path: string): void;
};
programApprovals: { has(hash: string): boolean; add(hash: string): void };  // was preConnectApprovals
```

- [ ] **Step 1: Failing tests, run against both the sqlite and the memory store, like the existing repo tests.**
  - `put then named returns it by kind and name`: put `{kind:'key', path:'/a/id', …}`. `named('key','id')` has length 1, and `named('database','id')` has length 0.
  - `put replaces the same kind and path`: the second `chosenAt` wins.
  - `snapshotSeed is true once after the migration`: it stores the list in `pendingSeed()` and deletes the marker together; a second call is `false` and stores nothing, also after reopening.
  - `program approvals keep pre-connect hashes across the rename`: open a v8 database holding a `pre_connect_approvals` row and migrate. `programApprovals.has(hash)` is true.
- [ ] **Step 2:** Run `pnpm test:unit packages/core/test/store/saved-path-grants.test.ts packages/core/test/store/program-approvals.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Migration 009 holds the `saved_path_grants` table from §2.4, plus:
    - an index on `(kind, name)`;
    - `CREATE TABLE saved_path_seed (pending INTEGER PRIMARY KEY) STRICT; INSERT INTO saved_path_seed VALUES (1);`
    - `ALTER TABLE pre_connect_approvals RENAME TO program_approvals;`
  - Header comment: "core-only; no RPC method writes it".
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `feat(core): store for saved-path grants and program approvals (ROB-121)`.

### Task 2: Saved-path grants service, seed and sweep

**Files:**
- Create: `packages/core/src/files/saved-grants.ts`, `packages/core/src/files/saved-paths.ts`
- Modify: `files/index.ts` (adds `savedGrantsOf(services)`, a WeakMap like `pathGrantsOf`), `files/grants.ts`, `files/paths.ts`, `files/path-grants.ts` (follow-ups A and B below), `server/ports.ts`, `start.ts` (seed then sweep, after `migrateConfirmTags`).
- Test: `packages/core/test/files/saved-grants.test.ts`, `packages/core/test/files/saved-paths.test.ts`, `packages/core/test/files/{paths,path-grants,grants}.test.ts` (whichever exist for the follow-ups), `packages/core/test/start.test.ts`

**Already in dev from #106; reuse it, don't copy it:**
- `files/grants.ts`: `GrantText { path; chosen? }`, `couldMatch(input, grants, platform?)` (the text check, no I/O) and `remoteLocation(file, platform?)`.
- `path-grants.ts` `require` order: `requireAbsolute`, then `couldMatch`, then `resolveFile`, then `matchChosen`.

**Follow-ups from the #106 re-check (coordinator additions, in this task):**
- **A. A link into a remote mount passes the text check.** Examples: Linux `/proc/self/root/net/evil/s/people.csv`, and macOS `/Volumes/<startup disk>/net/evil/…`, where the startup disk entry is a link to `/`. `realpath` follows the link, and the automounter mounts NFS from `evil`.
  - Fix in `files/paths.ts` `realPathOf`. Before `realpath`, walk the path's parts with `lstat`. At each link, `readlink` it and resolve the target plus the remaining parts. If `remoteLocation` of that path is non-null and `remoteAllowed(location)` is false, refuse before following it. Otherwise walk the new path again. Allow at most 40 links (ELOOP otherwise, as IO_ERROR).
  - A missing part ends the walk, as today: the missing tail is appended.
  - Refuse any path whose resolved text is under `/proc/`, or whose link target is, before any I/O on POSIX.
  - The refusal is INVALID_INPUT `notChosen`, with the message "<name> leads to a network or system location that wasn't chosen".
  - `realpath` still runs at the end, to normalize a path that now has no links.
  - The new optional parameter: `realPathOf(target, remoteAllowed = () => false)` and `resolveFile(input, paths, remoteAllowed?)`.
  - `chosenPathOf` (grant time: main's dialog already reached the path) passes `() => true`.
  - Each `require` passes `remoteAllowed(liveGrantsOfThatKind)`. This covers the SQL file grants (`resolveChosenFile`, `forget`), the path grants and the saved grants. `remoteAllowed(grants)` returns true for a location that `remoteLocation` gives for some grant's `path` or `chosen`.
  - App folders (`folderOf`) keep the default.
- **B. Host keys fold ASCII only.** In `remoteLocation`, `unc:` and `net:` hosts fold with `host.replace(/[A-Z]/g, (c) => c.toLowerCase())`, not `toLowerCase()`. The Kelvin sign `'K'` must stay `unc:Kelvin`, never `unc:kelvin`.

**Interfaces (produces):**
```ts
// files/saved-grants.ts
export function expandHome(input: string, home?: string): string | null; // '~', '~/x', '~\\x' → home-joined; absolute → path.resolve; else null
export interface SavedPathGrants {
  grant(kind: SavedPathKind, paths: readonly string[]): Promise<void>;   // main's, over the parent port
  require(kind: SavedPathKind, input: string): Promise<string>;           // the checked real path
  snapshotSeed(): boolean;                                                // sync, at the start: the store's snapshotSeed over the saved paths; false once taken
  seed(): Promise<number>;                                                // grants only from pendingSeed(), removing each row once granted or never grantable; returns grants added
  sweep(): number;                                                        // returns grants dropped
}
export function createSavedPathGrants(deps: { store: AppStore; paths: CorePaths; now?: () => Date; home?: string }): SavedPathGrants;
// files/saved-paths.ts
export function savedPaths(store: AppStore): { kind: SavedPathKind; path: string }[]; // the holders listed in §2.4, raw text
// files/grants.ts (follow-up A)
export function remoteAllowed(grants: readonly GrantText[], platform?: NodeJS.Platform): (location: string) => boolean;
```
`require` order:
1. `expandHome`, or `notChosen` when the result is null.
2. `couldMatch(expanded, named(kind, basename))`, with the grants as `GrantText`. No I/O.
3. `resolveFile(expanded, paths, remoteAllowed(named))`, which refuses `appData`.
4. `matchChosen`.

`seed` skips any path for which `remoteLocation` isn't null. Each `notChosen` hint is per kind, from a fixed map: `database` "Edit the connection and choose the file with Browse…", `key` "Edit the connection or server and choose the key with Browse…", `project` "Choose the folder again (Locate… for a Project, Local folder… for a code run)".

- [ ] **Step 1: Failing tests** (temp folders, as in `test/files/path-grants.test.ts`):
  - `require refuses a path never granted, with notChosen`.
  - `require accepts a granted path and returns its real path`.
  - `a key grant does not serve database`.
  - `a link repointed after the grant is refused`, as in the `sql` test.
  - `require refuses a UNC or /net path without touching fs`: spy on `fs.promises.realpath`/`lstat`/`stat` and expect no calls. This is Review Focus 5.
  - `require refuses a path inside the data folder even when granted (appData)`.
  - `expandHome`: `'~/k'` → `<home>/k`; `'k'` → null; `'%d/k'` → null.
  - `seed grants connections' and servers' paths once`: a store with a SQLite connection (`file: '~/db.sqlite'`), TLS files, a hop key and a server `keyPath`. `seed()` returns 4, and the next `seed()` returns 0. `require` passes for each. This is Review Focus 1, and it includes a file under a linked folder.
  - `seed skips network paths and paths that do not resolve`.
  - `seed ignores uiState`: setting `uiState` `core.migrations.*` doesn't re-run it.
  - `sweep drops grants no record holds and keeps fresh picks`: an unheld grant chosen 2 hours ago is dropped; one chosen 10 minutes ago is kept; one held by a code tab target in a workspace is kept.
  - `start.test.ts`: `a database file-grant message reaches the saved grants`, and `start seeds before serving the first call`.
  - Follow-up A: `a link to / followed by net/<host>/… is refused before anything under /net is touched`. Make a temp folder with a link `root → /`, then require `<tmp>/root/net/evil/s/people.csv`. Expect `notChosen`, and `lstat`, `stat` and `realpath` are never called with a path under `/net/`. Apply this to the path grants and the saved grants.
  - Follow-up A: `a path under /proc/ is refused without I/O`, for example `/proc/self/root/net/evil/s/people.csv`, with `fs` spied, on POSIX.
  - Follow-up A: `a granted file reached through a link into a granted remote location still resolves`. Fake the remote location with an injected `platform`/`remoteAllowed`, so no real network is touched.
  - Follow-up B: `remoteLocation('\\\\Kelvin\\s\\x', 'win32')` is `'unc:Kelvin'`, and a grant at `\\\\kelvin\\s\\x` doesn't make `couldMatch` pass for it.
- [ ] **Step 2:** Run `pnpm test:unit packages/core/test/files/saved-grants.test.ts packages/core/test/files/saved-paths.test.ts packages/core/test/start.test.ts` plus the follow-up test files. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `server/ports.ts` `FILE_GRANT_ACCESS` becomes `['sql','read','import','write','folder','database','key','project']`.
  - `start.ts` dispatches `database|key|project` to `savedGrantsOf(services).grant`, and the rest as today.
  - `savedPaths` reads the code tab targets from `workspace.load(windowId).applets.code.data` defensively: a payload that isn't a target is skipped, as `savedFileTabs` does.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `feat(core): durable grants for saved files, seeded once on upgrade (ROB-121)`.

### Task 3: Main (purpose dialogs, OS opens, the grant message)

**Files:**
- Modify: `apps/desktop/src/shared/{validate,handshake}.ts`, `main/{dialog-options,dialogs,file-grants,open-requests,index}.ts`, `main/locales/en.json`
- Test: `apps/desktop/test/{validate,dialogs,file-grants,open-requests,handshake}.test.ts` (`dialogGrants` and `openDialogOptions` are tested in `dialogs.test.ts`)

**Interfaces:**
- Consumes: the contract's `grant` unions (§3.1).
- Produces:
  - `FileGrantAccess` with the new kinds.
  - `dialogGrants(request, kind, paths)`: `true` maps as today, a string maps to itself, and an unknown value is refused earlier by `validate`.
  - `osOpenGrants(paths: readonly string[]): { access: FileGrantAccess; paths: string[] }[]`: `.sql` → `sql`; `.sqlite`, `.sqlite3`, `.db`, `.db3` → `database`, case-insensitive.

**Already in dev from #106:** `dialogDefaultPath`, `grantStartFolder`, `lastGrantedFolder` and `cleanFileName` in `dialog-options.ts`. A granting dialog never takes the renderer's folder.
- Treat **any** grant (`true` or a purpose string) as granting in these helpers. They test `grant === true` today.
- A `key` dialog opens in `~/.ssh` when that folder exists, with `showHiddenFiles`. Otherwise it opens as other granting dialogs do. Its result doesn't update the last granted folder, so the next CSV import doesn't open in `~/.ssh`.

**Follow-up C (coordinator addition): `cleanFileName` (`dialog-options.ts:87-93`).**
- Run the device-name check after the 255-unit cut and the trim. Today `"CON" + 252 spaces + "x"` comes out as `CON`.
- If the `_` prefix pushes the name past 255, cut it again, with the same surrogate and trailing-dot rules.
- Also cover `COM0`, `LPT0`, `COM¹`–`COM³`, `LPT¹`–`LPT³`, `CONIN$` and `CONOUT$`, also with an extension.

- [ ] **Step 1: Failing tests.**
  - Follow-up C: `cleanFileName('CON' + ' '.repeat(252) + 'x')` is `'_CON'`. Each of `COM0`, `LPT0`, `COM¹`, `COM³`, `LPT²`, `CONIN$`, `conout$.txt` gets the `_` prefix. A 255-unit device name with an extension stays at most 255 units after the prefix.
  - `string grants count as granting: a 'database' open dialog ignores the renderer's defaultPath`.
  - `a key dialog's result does not move the last granted folder`.
  - `validate accepts each dialog's own grant values and refuses others`: `openFile` with `'project'` throws, and `saveFile` with `'key'` throws.
  - `dialogGrants: grant 'key' on an open dialog grants key`, and `grant true is unchanged (read/write/folder)`.
  - `osOpenGrants grants database for .sqlite/.db and sql for .sql`.
  - `a key dialog opens in ~/.ssh with hidden files shown and ignores the renderer's defaultPath and title`. Mock `os.homedir` to a temp folder that contains `.ssh`. Assert the Electron options: `defaultPath`, `properties` includes `showHiddenFiles`, and `message`/`title` are main's strings.
  - `database and project dialogs use main's own title and message`.
- [ ] **Step 2:** Run `pnpm test:unit apps/desktop/test/validate.test.ts apps/desktop/test/dialogs.test.ts apps/desktop/test/open-requests.test.ts apps/desktop/test/file-grants.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The OS-open path sends `osOpenGrants` before forwarding, where it sends the `.sql` grant today (`index.ts:480-499`). Main's strings use `t()` from `main/strings.ts` and `{brand}`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `feat(desktop): dialogs grant what a pick is for; OS-opened databases are granted (ROB-121)`.

### Task 4: Connections check their files where they use them

**Files:**
- Create: `packages/core/src/runtime/connection-files.ts`
- Modify: `runtime/connection-manager.ts` (open path, `toolEndpoint`), `runtime/test-connection.ts`, `runtime/tunnel.ts`, `transfer/backup/index.ts`, `transfer/restore/index.ts`, `handlers/transfer.ts` (restore to SQLite requires `database`), `files/path-grants.ts` (`import` kind), `handlers/connections.store.ts:335-336` and `handlers/connections.external.ts:190-196` (require `import`)
- Test: `packages/core/test/runtime/connection-files.test.ts`, `test/transfer/handlers.test.ts`, `test/store/handlers.test.ts`, `test/importers/handlers.test.ts`

**Interfaces:**
- Consumes: `SavedPathGrants.require` and `expandHome` (Task 2); `remoteLocation` (`files/grants.ts`); `realPathOf` with its link walk (Task 2, follow-up A).
- Produces:
  - `requireConnectionFiles(config: ConnectionConfig, grants: SavedPathGrants): Promise<ConnectionConfig>`.
  - `requireHopKeys(hops: readonly SshHop[], grants: SavedPathGrants): Promise<SshHop[]>`.
  - `requireLocalSocket(socketPath: string, platform?: NodeJS.Platform): Promise<void>`.
    - On Windows, only `\\.\pipe\<name>`.
    - Elsewhere, an absolute path whose `remoteLocation` is null, not under `/proc/`, and whose `realPathOf` (default: remote refused) succeeds or ends in a missing tail.
    - Otherwise INVALID_INPUT "The socket path must be a local socket or pipe", with no I/O for text that is already remote.

- [ ] **Step 1: Failing tests.**
  - `a SQLite file never chosen is refused, naming the file`.
  - `a database grant opens it, and the driver gets the real path`.
  - `':memory:' needs no grant`.
  - `TLS files are checked only when ssl.mode is not disable`. This is Review Focus 3.
  - `hop keys are checked only when SSH is on`.
  - `one key pick serves two imported connections`. This is Review Focus 2.
  - `a \\\\host\\pipe\\x socket is refused before connecting (INVALID_INPUT)`, with `net.connect` spied; and `\\\\.\\pipe\\MySQL is allowed`. This is Review Focus 5.
  - `SQLite backup and restore refuse an ungranted connection file`.
  - `transfer.restore to a SQLite target requires a database grant for the backup`.
  - `connections.importFile and external.read refuse a read grant and accept import`.
  - `a read grant for Beekeeper's file can't be restored`. This is the #102 example.
- [ ] **Step 2:** Run `pnpm test:unit packages/core/test/runtime/connection-files.test.ts packages/core/test/transfer/handlers.test.ts packages/core/test/store/handlers.test.ts packages/core/test/importers/handlers.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Call `requireConnectionFiles` once where the open and the test take their config, and hand the checked config to `buildConnectParams`, the tunnel and `toolEndpoint`. Check that every call site listed in §1.1 gets the checked config, and that no site reads `config.file`/`ssl.*File`/`keyFile` unchecked (`grep`).
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `fix(core): connections open only the files the user chose for them (ROB-121)`.

### Task 5: Servers' keys

**Files:**
- Modify: `packages/core/src/servers/service.ts:60-71`
- Test: `packages/core/test/servers/service.test.ts`

- [ ] **Step 1: Failing tests.**
  - `servers.test refuses an ungranted keyPath, naming it`.
  - `a key grant lets it sign in`.
  - `jump host keys are checked too`.
- [ ] **Step 2:** Run `pnpm test:unit packages/core/test/servers/service.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Call `requireHopKeys(hopsOf(server), grants)` before `ssh.resolveHops`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `fix(core): server SSH keys only where the user chose them (ROB-121)`.

### Task 6: Projects and code folders

**Files:**
- Modify: `packages/core/src/projects/service.ts` (detect, create, update with `rootPath`), `applets/code/handlers/detect.ts`, `applets/code/targets.ts:150-158`
- Test: `packages/core/test/projects/service.test.ts`, `test/code/{detect,targets}.test.ts`

- [ ] **Step 1: Failing tests.**
  - `projects.detect refuses an ungranted folder without reading it` (spy on `readFile`).
  - `projects.create and update(rootPath) need a project grant`.
  - `a stored Project root keeps working (no grant needed after create)`.
  - `code.detect({ path }) and a local folder run need a project grant`.
  - `a Project environment run and a global run need none`.
  - `code.apply re-checks the folder`.
- [ ] **Step 2:** Run `pnpm test:unit packages/core/test/projects/service.test.ts packages/core/test/code/detect.test.ts packages/core/test/code/targets.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `require('project', root)` goes after `normalRoot` and before `existingFolder`. The store keeps `path.resolve(input)` as today.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `fix(core): Projects and code runs only in folders the user chose (ROB-121)`.

### Task 7: Program approvals (tools, PHP, editor)

**Files:**
- Create: `packages/core/src/programs/approve.ts`, `apps/desktop/src/main/confirm-program.ts`
- Modify:
  - `runtime/pre-connect/confirm.ts`: share `askOnce` with `approve.ts`; keep the `ensureApproved` API.
  - `transfer/tools/status.ts`: `toolStatuses` and `chooseTool` get `{ windowId, signal }`.
  - `handlers/transfer.ts`, `applets/code/php.ts`, `applets/code/detect.ts`, `applets/code/runners/local.ts` or its caller, `editor/open.ts`.
  - Main: `main/main-rpc.ts`, `main/index.ts`, and `main/confirm-command.ts`, whose escape and quote helpers move to `main/dialog-text.ts`.
- Test: `packages/core/test/programs/approve.test.ts`, `test/transfer/tools.test.ts`, `test/code/detect.test.ts`, `test/editor/open.test.ts`, `apps/desktop/test/confirm-program.test.ts`

**Interfaces (produces):**
```ts
export interface ProgramUse { use: 'dumpTool' | 'restoreTool' | 'php' | 'editor'; name: string; program: string; args: readonly string[] }
export const programHash: (use: ProgramUse) => string; // sha256 of JSON ['program', use, name, program, args]
export function ensureProgramApproved(use: ProgramUse, context: { windowId: string | null; signal?: AbortSignal },
  deps: { store: Pick<AppStore, 'programApprovals'>; main: MainClient }): Promise<void>;
// rejects PROMPT_CANCELLED (declined), UNSUPPORTED (no main), CANCELLED (signal), as confirm.ts does
```

- [ ] **Step 1: Failing tests.**
  - `a configured tool asks once, then runs without asking`.
  - `a declined tool does not run --version`: `execFile` is not called.
  - `a declined program is not asked about again until a restart`: the decline is remembered for the core's session (security review of #115, ROB-121).
  - `an auto-detected tool never asks`.
  - `a configured path behind a link whose target changes is still approved`. This is Review Focus 4: the approval is keyed by the configured path.
  - `a changed configured path asks again`.
  - `the PHP setting asks before phpVersion`.
  - `the editor command asks once per template`.
  - `programHash differs per use for the same program`.
  - Main: `the box names the program and its use, Cancel is the default, and only Run confirms`; `hidden characters are shown escaped`.
- [ ] **Step 2:** Run `pnpm test:unit packages/core/test/programs/approve.test.ts packages/core/test/transfer/tools.test.ts packages/core/test/code/detect.test.ts packages/core/test/editor/open.test.ts apps/desktop/test/confirm-program.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Approval comes before any `execFile` or spawn of a configured program. The `windowId` comes from the RPC origin, as pre-connect gets it. A non-absolute configured tool path counts as not set (it falls back to `PATH`, as for a path that isn't a file today). The PHP setting is resolved with `which`, as pre-connect resolves its program, before hashing.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `fix(core): a configured program runs only after the user approved it (ROB-121)`.

### Task 8: Renderer pickers

**Files:**
- Move: `packages/app/src/applets/database/features/connections/components/form/FileInput.vue` → `packages/app/src/shared/components/FileInput.vue`. Its strings move to `shell/locales/en.json` (`shell.fileInput.browse`, `.chooseFile`, `.newFile`).
- Modify:
  - `DriverFields.vue`, `TlsSection.vue`, `SshHopRow.vue`, `connections/actions.ts`, `ImportWizard.vue`;
  - transfer `PathInput.vue` and `RestoreDialog.vue`;
  - `features/projects/composables/actions.ts`, `ServerFormDialog.vue`, `JumpHostRow.vue`;
  - `applets/code/features/workbench/composables/run.ts`;
  - those features' locales.
- Test: `packages/app/src/shared/__tests__/components.test.ts` (FileInput) and the touched features' `__tests__` (the connections form, transfer, projects, code run).

- [ ] **Step 1: Failing tests.**
  - `FileInput passes its grant to openFile`.
  - `newFile adds New… that calls saveFile with the grant` (testid `<testId>.new`).
  - `the SQLite file field grants database and New… turns on create`.
  - `the socket field grants nothing`.
  - `TLS and SSH key fields grant key`.
  - `the server key and jump host key fields have Browse with grant key`.
  - `import dialogs grant import`.
  - `Restore grants database for a SQLite target and read otherwise`.
  - `the Project and code folder pickers grant project`.
- [ ] **Step 2:** Run `pnpm test:unit <each test file above>`. Expected: FAIL.
- [ ] **Step 3: Implement.** No new error UI. The core's `notChosen` message and hint show in the existing error displays.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `fix(app): pickers say what each file or folder is for (ROB-121)`.

### Task 9: PR

- [ ] Review the diff with the `designing-solid-dry` and `reviewing-for-security` skills. Fix what they flag, and answer the security checklist in the PR body with file:line.
- [ ] Run the e2e specs that use these pickers through the check slot, one at a time: the connection form's SQLite and SSH specs, and the transfer restore spec. Their dialog stubs must now grant.
- [ ] `git add -f .superpowers/plans/2026-10-19-saved-path-grants.md`, because `.superpowers/` is in the local exclude. Open the PR against `dev` with the title `fix(core): saved paths only where the user chose them`. The body lists the requirement (ROB-121), says that the full checks run on dev and that it ran on macOS only, with Windows and Linux needing a manual run, and names §2.12 item 1 as the recommended next task.
