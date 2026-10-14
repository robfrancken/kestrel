# projects

Suite integration I4 (`docs/superpowers/specs/2026-10-13-suite-integration-design.md` §5): the Projects UI. A
suite-wide feature: it belongs to no applet.

Behind the hidden setting `labs.projects` (default off, in no Settings section) until the code applet ships. With it
off, nothing here calls `projects.*` or `servers.*`, and the window looks as before: no title bar, the drag strips,
no Project commands in the palette, no Settings → Servers.

- **Title bar items:** the Project picker and the environment picker (`components/ProjectPicker.vue`,
  `EnvironmentPicker.vue`), rendered by the shell's `TitleBar`. The active Project is per window
  (`WorkspaceState.activeProject`); the workspace store holds it, `stores/projects.ts` holds the list and what the
  active environment resolves to. A window restored on a Project that is gone falls back to No project with a toast.
- **Overview** (`components/ProjectOverview.vue`): every Project, the chosen one's file state, detected facts, the
  `.env` suggestion (copyable text: `connections.new` takes no prefill), and one section per environment with its
  links, their hand-offs, Link existing… and Create new….
- **Settings → Servers** (`sections/servers.ts`): list, create, edit, test and remove Servers.
- **Prompts** (`composables/prompts.ts`): `confirm` (environment protection) and Server secrets. These work with the
  flag off too; the connections feature ignores them.
- **Commands:** `projects.open`, `projects.switch` (⌥⌘P / Ctrl+Alt+P), `projects.switchEnvironment` (⌥⌘N / Ctrl+Alt+N),
  `projects.manage`, `projects.showOverview`, `projects.editEnvironments`.

The dialogs render through the shell's `overlays` hook (`components/ProjectsOverlay.vue`), so they open in any applet
and without a connection.

Hand-offs: an applet's command with `handoff` (see `shell/types.ts`) shows in the overview for its link kinds, and
only while the applet its id starts with is present. Running one switches to that applet. The overview can link and
create Database connections (when that applet is present) and Servers; kinds later applets add get pickers when their
specs say how to list targets.
