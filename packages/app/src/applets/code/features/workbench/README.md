# workbench (the code applet)

Run-code design §6: PHP scratchpads, the editor, runs and their output. It is the code applet's only feature, so
nothing in the applet crosses a feature boundary.

## Where it shows

The shell shows the database applet's workspace (sidebar, tab strip, panels) only for the database applet; a later
applet gets its welcome view. So the workbench's welcome view, `CodeWorkbench.vue`, is the applet's whole view: the
scratchpads sidebar, its own tab strip, the scratchpad tab, and the empty state when nothing is open. Its open tabs
are kept in the window's `applets.code.data` (`WorkspaceState`, spec 02 §2.10), which the shell persists.

## Uses

- The core: `code.*` (scratchpads, environments, run, cancel, detect, class names), `projects.get` / `projects.resolve`
  / `projects.writeFile`, `safety.effectivePolicy`.
- The shell: commands, dialogs, toasts, platform (`openDirectory`), the workspace store's `activeProject`.
- Other applets only through command ids: `query.newTab` (Open in the database applet), guarded by
  `commands.exists`.
