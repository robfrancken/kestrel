# {applet.code}

{applet.code} ({applet.code.descriptor}) is the {brand} applet for running PHP against your app. Write a few lines in a scratchpad, press <kbd>⌘↩</kbd> / <kbd>Ctrl+Enter</kbd>, and see what they return as a tree, with their dumps, their output and every SQL query they ran, read through the query lens. It runs Laravel apps and plain PHP, on your computer, in a Docker Compose service or on a server over SSH, in the environment you're working in. Every feature is free.

Open it from the sidebar on the left of the window, or with <kbd>⌥⌘2</kbd> / <kbd>Ctrl+Alt+2</kbd>. It works best with a [Project](../guide/projects.md) open: the Project gives it its scratchpads, its environments and where each environment runs code.

<DocsScreenshot name="code-run" alt="{applet.code} with the shop Project's users scratchpad open: the scratchpads list, the header saying it runs in Docker (laravel.test) in Local for shop, with Changes to data set to Are kept and Run, PHP code in the editor with 3 queries marked on line 1, and the returned User #42 model as a tree, with its posts opened" caption="A run, on the Result tab" />

## Scratchpads

- [The start page](./scratchpads.md#the-start-page): a new scratchpad, or one you changed lately.
- [The scratchpads list](./scratchpads.md#the-scratchpads-list): yours, the ones shared in the Project folder, and past runs.
- [New, rename and delete](./scratchpads.md#new-rename-and-delete) scratchpads from the sidebar or the command palette.
- [Saved as you type](./scratchpads.md#saved-as-you-type), with your open tabs kept with the window.
- [Shared scratchpads](./scratchpads.md#shared-scratchpads): share one in the Project folder for your team, and **Save shared file** or **Save as personal copy** when you edit one.
- [The editor](./scratchpads.md#the-editor): PHP highlighting, and completion of keywords, functions and your Project's classes.

## Runs and their output

- [Run and cancel](./runs.md#run-and-cancel) with <kbd>⌘↩</kbd> / <kbd>Ctrl+Enter</kbd> and <kbd>⌘.</kbd> / <kbd>Ctrl+.</kbd>, within a [time limit](./runs.md#the-time-limit).
- [The status line](./runs.md#the-status-line): the head of the result card: how the run ended, how long it took, its queries and what became of the data.
- [Result](./runs.md#result): the returned value as a tree, with models, collections and their relations, and [View as table](./runs.md#view-as-table) for a list of models.
- [Exceptions](./runs.md#exceptions) with their trace and the failing line marked, and [runs that can't start](./runs.md#when-a-run-can-t-start), with what to do.
- [Dumps](./runs.md#dumps), [Output](./runs.md#output) and [Queries](./runs.md#queries).
- [History](./runs.md#history): the scratchpad's stored runs, kept after you quit, to view again, [compare](./runs.md#compare-two-runs), restore, or copy and save as Markdown.

## The query lens

- [Badges and the summary](./query-lens.md#badges-and-the-summary): slow queries, duplicates and N+1 groups, and which line of your code made them.
- [Run levels](./query-lens.md#run-levels): **Changes to data** are kept, rolled back or not allowed. Production starts with changes not allowed.
- [Dry run and the Writes tab](./query-lens.md#dry-run-and-the-writes-tab): what a run would change, rolled back; then [Apply](./query-lens.md#apply) it for real if the changes match.
- [The lint](./query-lens.md#the-lint): risky code marked as you type.
- [Explain and open in {applet.database}](./query-lens.md#explain): any query in a {applet.database} tab with its values filled in, and its plan on **Show plan**. [Open failing SQL](./query-lens.md#open-failing-sql) does the same for the query that threw.

## Targets

- [Where it runs](./targets.md#where-it-runs): the **Runs in** pill under the scratchpad's name; click it to run the code somewhere else.
- [Kinds of target](./targets.md#kinds-of-target): this computer, a Docker Compose service, or the environment's Server over SSH.
- [Configure a target](./targets.md#configure-a-target) for an environment, kept in the project file for everyone on the Project.
- [A local folder](./targets.md#a-local-folder), for code outside a Project.
- [Protected environments](./targets.md#protected-environments): staging and production ask before a run, and production starts read-only.
- [Which PHP runs](./targets.md#which-php-runs), and how to choose it.

## Settings

- **Settings → {applet.code}** holds the run time limit, the PHP binary for local runs, the slow query threshold, and how many runs [History](./runs.md#what-a-stored-run-keeps) keeps and with which values. See [Settings](../guide/settings.md#code).
