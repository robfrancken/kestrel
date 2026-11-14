# projects

Suite integration I4 (`docs/superpowers/specs/2026-10-13-suite-integration-design.md` §5): the Projects UI. A
suite-wide feature: it belongs to no applet.

Behind the setting `labs.projects`: on by default since code C1b (the maintainer's 2026-10-15 amendment to the suite
integration design), and listed in no Settings section. With it off, nothing here calls `projects.*` or `servers.*`:
the sidebar has no Project switcher, the palette no Project commands, and Settings no Servers section.

- **Sidebar item:** the Project switcher (`components/ProjectSwitcher.vue`), one menu with the Projects and the active
  Project's environments, rendered at the top of the shell's sidebar. The active Project is per window
  (`WorkspaceState.activeProject`); the workspace store holds it, `stores/projects.ts` holds the list and what the
  active environment resolves to. A window restored on a Project that is gone falls back to No project with a toast.
  Before any Project exists it reads "No project yet", in grey.
- **Home** (`home/register.ts`, UI design pass §3): the Project Home is about (`ctx.home.project`): its name, its
  environments in one sentence, Project settings (its Projects page), and "Lately" (`components/home/HomeLately.vue`,
  the three newest timeline events from `stores/activity.ts`, and a link to its timeline). With the flag off or no
  Project, Home is the welcome.
- **Projects page** (UI design pass, UI-9; `components/ProjectsPage.vue`, a shell page opened through
  `composables/page.ts`, whose params name the Project): "All projects" (`ProjectList.vue`) without one, else the
  Project (`ProjectOverview.vue`): its folder and file state as a sentence, Edit environments, the rest in ···, at most
  one notice (missing folder, invalid file, else the `.env` database: copyable text, `connections.new` takes no
  prefill), and one section per environment with its protection in words and its links as rows, each with Open and a
  ··· menu of its other hand-offs and Unlink, or Link one when nothing of a linkable kind is linked. The environment's
  ··· menu holds its hand-offs, Link existing… and Create new…. Detected facts fold under "More". Escape goes back.
- **Settings → Servers** (`sections/servers.ts`): list, create, edit, test and remove Servers.
- **Prompts** (`composables/prompts.ts`): `confirm` (environment protection) and Server secrets. These work with the
  flag off too; the connections feature ignores them.
- **Timeline** (suite principles §6, `components/TimelineTab.vue`): a view of the Project's page, from its ··· menu. Approvals, blocks and
  significant actions on protected environments, newest first, filtered by environment, applet, actor and kind, a page
  at a time, live from `timeline.appended`; an entry with a link opens it as an in-app link; **Export…** writes Markdown
  or JSON through `timeline.export`. Test ids `projects.timeline.*`.
- **Commands:** `projects.open`, `projects.switch` (⌥⌘P / Ctrl+Alt+P), `projects.switchEnvironment` (⌥⌘N / Ctrl+Alt+N),
  `projects.manage`, `projects.showOverview` (optionally `{ projectId }`), `projects.editEnvironments`, `projects.newServer` (the
  Server form, which the connection form's "Add a server…" opens), and
  `shell.openTimeline`: the envelope's Project (else the active one) on its timeline, filtered by the payload's filter
  and the link's environment; its palette verb is "timeline", and links open it whatever `labs.projects` says.

The dialogs render through the shell's `overlays` hook (`components/ProjectsOverlay.vue`), so they open in any applet
and without a connection.

Hand-offs: an applet's command with `handoff` (see `shell/types.ts`) shows in the overview for its link kinds (or, with
`kinds: 'environment'`, in each environment's ··· menu), and only while the applet its id starts with is present. One on
the link allowlist that opens with no payload gets **Copy link** (suite principles §5.2). Running one switches to that applet. The overview can link and
create Database connections (when that applet is present) and Servers; kinds later applets add get pickers when their
specs say how to list targets.
