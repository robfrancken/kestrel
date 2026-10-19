# {applet.code}

{applet.code} ({applet.code.descriptor}) is the {brand} applet for running PHP against your app. Write a few lines in a scratchpad, press <kbd>⌘↩</kbd> / <kbd>Ctrl+Enter</kbd>, and see what they return as a tree, with their dumps, their output and every SQL query they ran. It runs Laravel apps and plain PHP, on your computer, in a Docker Compose service or on a server over SSH, in the environment you're working in. Every feature is free.

Open it from the applet rail on the left of the window, or with <kbd>⌥⌘2</kbd> / <kbd>Ctrl+Alt+2</kbd>. It works best with a [Project](../guide/projects.md) open: the Project gives it its scratchpads, its environments and where each environment runs code.

<DocsScreenshot name="code-run" alt="{applet.code} with the shop Project's users scratchpad open: the scratchpads sidebar, the toolbar with the Local target, Run and Roll back, PHP code in the editor, and the returned User #42 model as a tree, with its posts opened" caption="A run, on the Result tab" />

## Scratchpads

- [The start page](./scratchpads.md#the-start-page): a new scratchpad, or one you changed lately.
- [The sidebar](./scratchpads.md#the-sidebar): the scratchpads of the Project you're in, the ones shared in its folder, and global ones.
- [New, rename and delete](./scratchpads.md#new-rename-and-delete) scratchpads from the sidebar or the command palette.
- [Saved as you type](./scratchpads.md#saved-as-you-type), with your open tabs kept with the window.
- [Shared scratchpads](./scratchpads.md#shared-scratchpads): save one to the repository for your team, and **Save** or **Save as personal copy** when you edit one.
- [The editor](./scratchpads.md#the-editor): PHP highlighting, and completion of keywords, functions and your Project's classes.

## Runs and their output

- [Run and cancel](./runs.md#run-and-cancel) with <kbd>⌘↩</kbd> / <kbd>Ctrl+Enter</kbd> and <kbd>⌘.</kbd> / <kbd>Ctrl+.</kbd>, within a [time limit](./runs.md#the-time-limit).
- [The status line](./runs.md#the-status-line): how the run ended, how long it took, the PHP version, where it ran and whether it was rolled back.
- [Result](./runs.md#result): the returned value as a tree, with models, collections and their relations, and [View as table](./runs.md#view-as-table) for a list of models.
- [Exceptions](./runs.md#exceptions) with their trace and the failing line marked, and [runs that can't start](./runs.md#when-a-run-can-t-start), with what to do.
- [Dumps](./runs.md#dumps), [Output](./runs.md#output) and [Queries](./runs.md#queries), where any query opens in a {applet.database} query tab.
- [Roll back](./runs.md#roll-back): run inside a database transaction that's undone afterwards.
- [Run history](./runs.md#run-history): the scratchpad's last 20 runs, each one to look at again, read-only.

## Targets

- [The target chip](./targets.md#the-target-chip): where the scratchpad runs, and a menu to run it somewhere else.
- [Kinds of target](./targets.md#kinds-of-target): this computer, a Docker Compose service, or the environment's Server over SSH.
- [Configure a target](./targets.md#configure-a-target) for an environment, kept in the project file for everyone on the Project.
- [A local folder](./targets.md#a-local-folder), for code outside a Project.
- [Protected environments](./targets.md#protected-environments): production asks before a run, and rolls back by default.
- [Which PHP runs](./targets.md#which-php-runs), and how to choose it.

## Settings

- **Settings → {applet.code}** holds the run time limit and the PHP binary for local runs. See [Settings](../guide/settings.md).
