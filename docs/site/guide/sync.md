# Sync

{brand} can keep your connections, saved queries, snippets and settings the same on each of your computers. It syncs through a folder or a git repository that you choose and control. There is no {brand} account and no {brand} server: your cloud drive, or your git host, moves the files between computers.

Sync is off until you turn it on in **Settings → Sync**. While it's off, {brand} reads and writes no sync file, watches nothing and runs no `git`.

::: warning Anyone who can write to the folder can change what syncs
Treat the sync folder like your saved connections: share it only with your own computers. {brand} holds back the changes that could run code, send a password somewhere new or lower your protection until you apply them on each computer (see [Changes that wait for you](#changes-that-wait-for-you)), but anyone who can write the folder can still rename a connection or change a saved query.
:::

## Turning it on

In **Settings → Sync**, pick one:

- **Choose a folder…** A folder your cloud drive keeps in step (iCloud Drive, Dropbox, OneDrive, Google Drive, a network share). Pick an empty folder on the first computer, and the same folder on the others: {brand} writes a `manifest.json` there the first time, and joins a folder that already has one. A folder that holds other files is refused. Files whose names start with a dot, such as `.DS_Store`, don't count.
- **Choose a git repository…** A local clone of a repository that holds only {brand}'s files (it may also have a `README.md` and a `.gitignore`). See [Syncing through git](#syncing-through-git).

Then choose **What to sync**: connections and groups, saved queries, snippets, and settings. All four are on to begin with. Turning one off stops syncing it on this computer, and doesn't delete anything.

## What syncs, and what never does

| What                          | Syncs                                                                                                                                                                                  | Stays on each computer                                                                                                                                                                                                             |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Connections and groups**    | Name, engine, host, port, user, database, SSH hops, TLS mode, options, color, environment tag, safe mode, startup SQL, tunnel and cloud sign-in settings, the group it's in            | Passwords (unless you [encrypt them](#passwords)), the SQLite file and socket, TLS files, SSH key files, options that are files, the kubeconfig, the pre-connect command, the password policy                                      |
| **Groups**                    | Name, parent and order                                                                                                                                                                 | Whether the group is collapsed                                                                                                                                                                                                     |
| **Saved queries and folders** | The query, its name and folder                                                                                                                                                         | When it was made and changed                                                                                                                                                                                                       |
| **Snippets**                  | Every snippet                                                                                                                                                                          |                                                                                                                                                                                                                                    |
| **Settings**                  | Editor, grid, query, history and plan settings, appearance, keyboard shortcuts, language, the safety ladder and default levels, and the other settings meant to be the same everywhere | Settings that belong to one computer: the update channel, paths to programs, log level, the editor command, the containers and worktree folder {applet.sites} uses, and every setting added in a later version until it's reviewed |

**Never synced:** query history and results, open tabs and drafts, layout, Projects (share the project file through its own repository), Servers and their keys, known SSH hosts, snapshots, accounts and tokens, MCP and AI access, approvals for pre-connect commands and recipes, the timeline, the Network ledger and custom theme files.

A saved query or snippet for a connection this computer doesn't have yet stays as it is, and shows once that connection arrives.

## Passwords

Passwords are **not synced** unless you choose **Encrypt them with a passphrase**. With that on:

- **The passphrase** must be at least 12 characters, and the same on every computer. The first computer to set one writes a check value to the folder; the others must enter a passphrase that opens it. A wrong passphrase changes nothing: no file, no stored password.
- **{brand} keeps the passphrase** in your operating system's secret storage, as it keeps connection passwords. On Linux without a keyring it can't keep it safely, so it asks for it each time {brand} starts ("Enter it each time {brand} starts"). **Forget passphrase on this computer…** removes the saved one, after asking; sync pauses on this computer until you enter it again.
- **Each password is encrypted for one connection, one password field and one address.** A password copied to another connection, or to the same connection after its host, port, user, TLS mode or SSH hops changed, doesn't open.
- **Sync never deletes a saved password.** A file without a password, or a computer that keeps passwords out of sync, leaves the passwords saved here as they are. Delete a password on each computer.
- **Change passphrase…** asks for the new one twice, then encrypts every password in the folder again, including those only another computer saved. The other computers then ask for the new passphrase. If the change stops halfway (you quit, the disk fills up), {brand} finishes it the next time it starts; on a computer that can't keep the passphrase, it asks for the old one and then the new one.

**If you lose the passphrase,** the encrypted passwords in the folder can't be opened by anyone, {brand} included. Each computer keeps the passwords it already saved. To start again, turn sync off, choose a new empty folder and set a new passphrase.

::: warning What a passphrase can't protect against

- **Anyone who can read the folder can try passphrases offline** against the check value, as fast as their computer allows. That's why the minimum is 12 characters: use a long one you don't use anywhere else.
- **A git repository keeps every old version.** Someone who can push to it can bring back an older encrypted password for the same connection and address, so that it replaces the current one on your computers. Change a password that leaked on the database server, not only in {brand}.
  :::

## When it syncs

- 5 seconds after you change something that syncs.
- 2 seconds after the folder changes, and once a minute in any case, for cloud drives that don't report changes.
- At once when you click **Sync now** in Settings → Sync.

The status bar shows sync's state, with the number of items waiting for you; click it to open Settings → Sync. After an error, {brand} tries again after 1, 2 and 5 minutes, then every 15 minutes; **Sync now** always tries at once.

**Turn off sync on this computer…** stops syncing on this computer, after asking, and leaves the files in the folder as they are. The items waiting in **To review** are dropped, and the passphrase saved here is forgotten.

## When both computers changed the same thing

Each connection, group, saved query, snippet and setting syncs on its own. When two computers changed the same one since they last agreed, the one changed last wins on both, and the other version goes to **To review** in Settings → Sync as "Changed on both computers":

- **Use the other version** puts it back here, and it syncs to the others.
- **Keep this computer's version** keeps the winner, which this computer already has. The other computer's change is overwritten at the next sync.

An edit beats a delete: a connection deleted on one computer and edited on the other comes back, and the deletion is listed.

### Cloud drives

- **Conflicted copies** (`… (conflicted copy).json`, `… 2.json`) that Dropbox, OneDrive or iCloud make are ignored: their names aren't {brand}'s. When a cloud drive later puts another computer's older file over a newer one {brand} wrote, {brand} sees that and writes its own again, listing the other as changed on both computers.
- **A file that isn't downloaded yet** (an iCloud placeholder), half written, or unreadable is skipped for this run and read again on the next. It never counts as deleted.
- **A folder that's gone** (a drive that isn't mounted, a folder the cloud drive hasn't brought down yet) deletes nothing: sync waits until it's back.

## Changes that wait for you

Some changes from another computer are held until you apply them on this one, because applying them could hurt you if someone else wrote them. They appear in **To review** as "Waiting for you", with the reason and every field that changed, as text:

| Reason                                      | When                                                                                                                                                                                                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Runs code on this computer**              | Startup SQL, a tunnel or a cloud sign-in is added or changed, also on a new connection. The startup SQL shows in full.                                                                                                                                     |
| **Sends a saved password to a new address** | The host, port, user, TLS mode, an option, an SSH hop, a tunnel or the sign-in changes on a connection this computer would send a credential with: a saved password, a pre-connect command that prints one, an SSH key or agent, or a password you'd type. |
| **Lowers protection**                       | The environment tag, the safe mode or the TLS mode steps down; a safety setting loosens (a rung of the safety ladder, a default level, typed confirmation for production); the MCP row or time limits rise; run history keeps more output.                 |
| **Deletes most of its kind**                | One sync would delete more than half of this computer's connections, groups, saved queries, folders or snippets: one of one, two of three. All of that run's deletions of that kind wait together, with **Apply all** and **Keep all**.                    |

- **Apply** applies the version as it arrived. Nothing connects to a new host before you apply it.
- **Keep this computer's** keeps yours and ignores that version; a later, different version is decided afresh.
- **Editing it here** ends the hold: your edit syncs, and the held version is listed as changed on both computers.

Deletions that stay under half wait for nothing, so someone who can write the folder could still delete a few at a time over several syncs. Keyboard shortcuts sync without a hold: a shortcut can only run a command, and commands still ask before anything risky.

## Syncing through git

Choose a repository you use only for sync: its root holds `manifest.json`, the folders below, and at most a `README.md` and a `.gitignore` (files your operating system leaves there, such as `.DS_Store` or `Thumbs.db`, are fine; {brand} never adds them). It needs git 2.24 or later. {brand} runs your own `git`, found on your `PATH` (only its absolute folders) or in the usual install folders.

- **The remote** must be reached over SSH (`git@github.com:you/sync.git`) or HTTPS; plain HTTP only to this computer. A remote that's a folder or a `file://` path isn't accepted: git would run that repository's own hooks, outside {brand}'s switches.
- **Each sync** fetches the branch's upstream, checks what it holds, resets the work tree to it, writes this computer's changes, commits and pushes. If another computer pushed first, it starts again, up to three times.
- **No upstream:** {brand} commits, and the commits stay on this computer until you add a remote and set the branch's upstream (`git push -u`).
- **{brand} switches off** hooks, filters, signing, symlinks and attributes for its own git commands, ignores `GIT_DIR`, `GIT_WORK_TREE` and the other `GIT_*` variables except `GIT_SSH` and `GIT_SSH_COMMAND`, and never asks for a password. The repository's `.gitignore` can't hide {brand}'s files.
- **An upstream holding anything else** (a link, a submodule, `.gitattributes`, another file, a file over its size limit) is refused before anything is checked out, and your work tree stays as it was.
- **A merge, rebase or cherry-pick in progress** stops sync until you finish or abort it.
- **{brand} commits only its own files:** the manifest and one file per entity. Anything else in its folders stays out of the commits.
- **{brand} gives git no credentials.** git uses your SSH keys, credential helper and settings, as it does in a terminal. A remote that needs a password fails rather than asking.
- **The repository's own config is used as written,** as in a terminal: `core.sshCommand`, `credential.helper`, `core.askPass`, `remote.*.uploadpack` and `url.*.insteadOf` can all run programs. Anyone who can write the repository's `.git` folder can run code through them, so keep it on your own computer.
- **A git server's own words** (the `remote:` lines it prints) can appear in a sync error, as plain text.

::: info git's network isn't {brand}'s
git connects to your git host itself, with your git settings and credentials. {brand} lists the host in the [Network ledger](./settings.md#network), but it can't check or block git's connections. A folder target opens no connection at all: your cloud drive's own app moves the files.
:::

## The files

For people who look inside the folder. {brand} writes JSON with sorted keys and a newline at the end, so equal data gives equal files and small diffs.

```
manifest.json                 the format version and, with passwords, the passphrase's check value
connections/<id>.json         one file per connection
groups/<id>.json
savedQueries/<id>.json
savedQueryFolders/<id>.json
snippets/<id>.json
settings/<setting key>.json   only for settings not at their default
```

- **An id** is lower case: letters, digits, `-` and `_`. A connection whose id doesn't fit, or a file that fails its checks, is skipped and counted in Settings → Sync.
- **Each file** holds `version`, `kind`, `id`, `modifiedAt`, `by` (the computer and its name) and `data`; a connection's may also hold `secrets`, its encrypted passwords. A file that carries a pre-connect command, a password policy, timestamps or a password in plain text is refused.
- **Limits:** 256 KiB per file (1 MiB for a saved query), 10,000 files of each kind, 64 MiB in all. A file over its limit is skipped; a folder over the total stops the sync before anything is applied.
- **Links** are never followed: a linked folder or file is refused.
- **A newer {brand}** may write a newer format. An older one stops with "written by a newer version" rather than misread it; use the same version on every computer.
