# handoffs

Suite principles F4 (`docs/superpowers/specs/2026-10-14-suite-principles-shell-design.md` §5): hand-offs and links. A
suite-wide feature: it belongs to no applet, and links work whatever `labs.projects` says.

- **Links** (`<scheme>://<applet>/<command>?project=…&env=…&p=…`, the scheme being the brand's `executableName`). The
  shell (`services/links.ts`) validates every link against `HANDOFF_CATALOGUE` (allowlist, size, payload schema) and
  hands it to this feature's presenter, registered as the `linkPresenter` service. Links from outside the app (an
  `OpenRequest`, an OS notification click) always show the confirmation sheet; in-app links (timeline entries, the
  notification list) run at once when nothing needs choosing, after the same checks.
- **Resolution** (`composables/resolve.ts`) uses core data only: `project` matches a Project's file name, else its local
  name (several → a picker; none → "You don't have a Project named …"); `env` must exist in it; a command whose catalogue
  entry has a link target takes the environment's own link (several → a picker; none → **Link one…**, which opens the
  Project overview through `projects.showOverview`).
- **The sheet** (`components/LinkSheet.vue`, test ids `handoffs.sheet.*`): "Open in {applet} · {project} · {environment}:
  {what}?", where `what` is the receiving command's `handoff.describe`, and what the link carries as plain text (at
  most 20 lines). Only **Open** runs the command, which opens UI and never executes anything. Refusals name the reason
  and only close.
- **`shell.openInEditor`** (`composables/editor.ts`): `{ path, line, column, remoteRoot }` plus the envelope's Project,
  run by the core with the user's editor command (Settings → General). Without one set, a toast offers the setting. Its
  catalogue entry has `link: false`: a link never reaches it.

In browser mode `?link=<url>` stands in for an OS link, for `pnpm dev:web` and the browser tests.
