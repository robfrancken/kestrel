---
name: reviewing-for-security
description: Use when a change touches Electron main, preload or IPC, core RPC handlers, anything that runs SQL, shell, SSH or Docker commands, reads files or paths, parses untrusted input (imported connection or settings files, project files, remote or log output), handles passwords, tokens or other secrets, opens URLs, renders HTML, or adds or upgrades a dependency; and before opening any PR.
---

# Reviewing for security

Holes here sit at trust boundaries: renderer → main, renderer → core, file or network → core, remote output → renderer. Agents catch the famous bugs. They miss this repo's seams: the IPC wrapper that checks the sender, the 48 h release age, the log redactor's blind spot, and the driver API having no bind parameters.

**Rule:** for each row whose trigger your diff hits, write `#n OK (file:line)` or `#n FAIL: fix`. An unanswered row counts as a failure. "Checks pass" and "it's urgent" change nothing: lint sees none of this. Details for each row: [checklist.md](checklist.md).

| #   | Trigger                                             | Rule                                                                                                                                                                              | OWASP · ASVS 4.0.3          |
| --- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| 1   | IPC channel                                         | `onInvoke`/`onMessage` (`main/ipc.ts`), never raw `ipcMain.handle/on`: they reject senders that aren't app windows. Re-validate arguments in main (`shared/validate.ts`).         | A01 · V4.1.1, V5.1.3        |
| 2   | Window, `webPreferences`, `loadURL`                 | `sandbox`, `contextIsolation` on, `nodeIntegration` off. Load bundled app pages only, never HTML from the data dir or the web. Keep the CSP.                                      | A05 · V14.4.3               |
| 3   | Opening a URL                                       | Only via `IPC.openExternal` → `isAllowedExternalUrl` (https, mailto).                                                                                                             | A01 · V5.1.5                |
| 4   | `v-html`, library HTML                              | Avoid it. Otherwise escape first (`escapeXML: true`). DB, log and remote text is hostile.                                                                                         | A03 · V5.3.3                |
| 5   | SQL                                                 | Through the safety gate (`safety.check`, `checkAppReads`). The driver has **no bind params**: values go through `dialect.literal()`, names through `quoteIdentifier()`. No `${}`. | A03, A04 · V5.3.4           |
| 6   | `child_process`, ssh2 `exec`, `docker compose exec` | Local: argv array, no `shell: true`. SSH is always a shell string: single-quote each argument, `--` before paths, integers as integers. Allow-list names.                         | A03 · V5.3.8                |
| 7   | Path from input                                     | Resolve it, then require it to stay inside the root.                                                                                                                              | A01 · V12.3.1               |
| 8   | Untrusted JSON or files                             | zod `safeParse`, allow-listed keys, no hand-written deep merge (`__proto__`). Fields that run things aren't importable.                                                           | A08 · V5.1.2, V5.1.4        |
| 9   | Secrets                                             | Never in the renderer, logs, error `message` or `detail`. `redact()` scrubs secret-named **fields** only, so a secret interpolated into a message string leaks.                   | A09 · V7.1.1, V7.4.1        |
| 10  | Dependency added or bumped                          | The version must be **≥ 48 h old** (`npm view <pkg> time --json`). Use a range, never `latest`. Run `pnpm licenses:check`. `allowBuilds` gets an entry with a reason.             | A06, A08 · V14.2.1, V14.2.4 |

## Red flags

`ipcMain.handle(` · `${…}` going into `execute`/`exec`/`spawn` · `shell: true` · `JSON.parse` with no schema · `logger.*(` with `${config}` · `"latest"` · `loadURL('file://`

| Excuse                          | Reality                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| "npm view says 0.7.2, pin it"   | Pinning isn't the rule. Check `time["0.7.2"]` is more than 48 h old.                       |
| "The preload already validates" | A compromised page skips the preload.                                                      |
| "The logger redacts secrets"    | Only in fields, not in the message.                                                        |
| "stderr can't hold credentials" | Remote and driver output can echo env vars and DSNs. `redact()` it and cap it, or drop it. |
| "It's our own log viewer page"  | It lives in a writable folder, so treat it as remote.                                      |
