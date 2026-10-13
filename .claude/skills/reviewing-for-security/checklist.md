# Security checklist (detail for each row of SKILL.md)

Row numbers match the quick-reference table. Spec references: `01-architecture.md` §4.5 (safety gate), §4.10 (logging), §7 (Electron security); `02-contracts.md` §10 (preload API).

## 1. IPC (main ⇄ renderer)

- Register channels with `onInvoke` / `onMessage` from `apps/desktop/src/main/ipc.ts`. They drop events whose sender isn't one of the app's windows (`windowFor(event.sender)`). Raw `ipcMain.handle` accepts any frame, including an iframe or a navigated-away page.
- Re-validate each argument in main with `apps/desktop/src/shared/validate`. The preload checks too, but a compromised renderer can skip it.
- The preload exposes narrow functions through `contextBridge`, never `ipcRenderer` itself or a generic `send(channel, …)`.
- Main never returns secrets to the renderer. `main.secrets.*` serves the core only.

## 2. Windows, navigation, CSP

- `webPreferences`: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity` left on. Copy `windows.ts`; don't hand-roll a window.
- `security.ts` blocks `will-navigate` and routes `setWindowOpenHandler` to the external-URL policy. New `webContents` (webviews, extra windows) need the same handlers.
- Load only the bundled renderer (dev server or `out/`). Never `loadURL('file://' + dataDir…)` or a remote URL: anything in the data dir can be written by other programs or an import.
- Keep the CSP in `renderer/index.html`. Don't add `unsafe-eval`, remote `script-src`, or `connect-src *`. The renderer talks to the core over its port, not to the internet.

## 3. Opening URLs and files

- `shell.openExternal` only via `IPC.openExternal`, which checks `isAllowedExternalUrl` (https and mailto only). `file:`, `smb:`, custom protocols and `javascript:` can launch programs.
- Need `http://localhost` (an HTTP client, a docs server)? That widens the policy: ask the maintainer, don't edit the helper in a feature branch.
- `shell.openPath` / `showItemInFolder` only for paths the user picked in a main-process dialog.

## 4. Rendering HTML

- Prefer text interpolation (`{{ }}`). `v-html` needs a reason in a comment.
- Library HTML output: turn escaping on (`ansi-to-html`: `escapeXML: true`; markdown: sanitize, no raw HTML).
- Untrusted sources include: DB cell values, driver error text, remote logs, HTTP responses, imported file names.

## 5. SQL

- Every path that runs SQL calls the gate: `safety.check(...)` for user SQL, `checkAppReads` / `summaries` (`runtime/table/statements.ts`) for app-generated reads, `confirmationFor` for previews. Calling `session.execute` without one bypasses read-only mode and confirmations.
- `DriverSession.execute(sql, opts)` takes no parameters. Build statements with `dialect.quoteIdentifier(name)` and `dialect.literal(value, column)`. Never `` `WHERE name = '${x}'` ``.
- Imported or stored SQL (startup SQL, saved queries) runs only when the user acts, and still through the gate.

## 6. Commands (local, Docker, SSH)

- Local: `spawn(cmd, args)` / `execFile`, `shell: false` (default). Windows `.cmd`/`.bat` need a shell: avoid them or escape for `cmd.exe` explicitly. Use `jobs/process-tree.ts` for long-running jobs (kill trees, `windowsHide`).
- `docker compose exec`: argv array; pass `-T`; check the service name with a regex that forbids a leading `-`, and against `docker compose config --services`. A snippet is one argv entry, not part of a string.
- ssh2 `client.exec(cmd)` always goes through the remote shell. Quote each argument with POSIX single quotes (`'` → `'\''`), put `--` before paths, and validate numbers as integers in the schema.
- Set timeouts, honour the handler's `signal`, and cap output size.
- Log the command with user content replaced (size, hash), never the content.

## 7. Paths

- `path.resolve(root, input)`, then require `resolved === root || resolved.startsWith(root + path.sep)`. Check after resolving symlinks (`realpath`) when writing.
- File and snippet names: allow-list characters (`/^[\w.-]+$/`, no leading `.`).
- A `filePath` from the renderer should come from a main-process dialog result, not free text.

## 8. Untrusted input and merges

- Trust boundaries: RPC params (the contract's zod schemas already validate these, so don't widen them to `z.any()`), imported files, project files (compose, `.env`, `composer.json`), remote command output, HTTP responses.
- `safeParse` with the contract schema; report issue **paths**, never the values.
- No generic deep merge. Merge per known key, with `Object.hasOwn`, skipping `__proto__`, `constructor` and `prototype`, or build a fresh object from the parsed schema.
- Imported fields that run things or lower protection (startup SQL, tool paths, safety levels, log level) are dropped or need explicit user confirmation.

## 9. Secrets

- Secrets live in the core's SecretBroker. The renderer gets `storedSecrets` flags, never values.
- `logger.*(message, fields)`: `redact()` scrubs secret-named keys and `user:pass@` in URLs, inside **fields** only. Never interpolate config, connection strings or file content into `message`.
- `suiteError(code, message, { detail })`: both reach the renderer. No passwords, tokens, full configs or raw file content.
- Output you didn't write (driver errors, remote or Docker `stderr`, tool output) can echo DSNs, env vars and `.env` values. Pass it through `redact()` and cap its length before putting it in `detail` or a log, or leave it out.
- Copy-to-clipboard (cURL, connection URLs) uses placeholders by default.

## 10. Dependencies

- Before adding: `npm view <pkg> time --json`. The chosen version must be at least 48 hours old (pnpm's own one-day `minimumReleaseAge` gate is the floor).
- Add with a range (`pnpm add 'pkg@^3'`), never `latest` or `*`. Commit the lockfile.
- `pnpm licenses:check` must pass.
- An install script fails `pnpm install` (`ERR_PNPM_IGNORED_BUILDS`): add it to `allowBuilds` with `false` unless it really must build, and say why in the PR.
- Prefer no dependency: check whether the platform (`Intl`, `node:*`) or an existing package already covers it.
