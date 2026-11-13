# Scratchpads

A scratchpad is a piece of PHP you keep in {brand}: a few lines to look at a model, try a query or fix a record. Each one opens in its own tab, saves as you type, and runs where its [target](./targets.md) says.

## The start page

With no scratchpad open, {applet.code} shows its start page: **New scratchpad**, and under **Recent** the five scratchpads you changed last. Click one to open it.

<DocsScreenshot name="code-start" alt="{applet.code} with no scratchpad open: the Scratchpads list with users and orders under Mine, top-customers.php under Shared in the project folder and scratch under Not in a project, and the start page with New scratchpad and three recent scratchpads" caption="The start page" />

## The scratchpads list

The **Scratchpads** list on the left has the window's Project's scratchpads:

- **Mine**: your scratchpads in the Project chosen in the sidebar. Choose another Project and the list follows.
- **Shared in the project folder**: the scratchpads saved as files in the Project's folder, for everyone on the Project. They're marked **shared**: a file in the Project folder, whose edits stay in {brand} until you choose **Save shared file**. See [Shared scratchpads](#shared-scratchpads).
- With **No Project** chosen, **Mine** lists the scratchpads that belong to no Project instead. A Project is a workspace, so they don't show in a Project.

Under **History**, **Past runs** shows the runs kept of these scratchpads (see [History](./runs.md#history)), and **New scratchpad**, at the bottom, starts one. With **No Project** chosen, the scratchpads in no Project show as **Mine**. Show or hide the sidebar with <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd>, and drag its edge to make it wider.

Click a scratchpad to open it in a tab; one that's already open comes to the front. Close a tab with its **×**, a middle click, or <kbd>⌘W</kbd> / <kbd>Ctrl+W</kbd>. The left and right arrow keys move between tabs. Your open tabs belong to the window, and come back with it.

## New, rename and delete

**New scratchpad** is the button at the top of the sidebar, the button on the start page, and a command in the [command palette](../guide/command-palette.md). The new scratchpad is called "Scratchpad 1" (or the next free number), opens in a tab, and belongs to the Project and environment you're in, or to no Project when **No Project** is chosen.

You can also start one from elsewhere: the **New scratchpad** hand-off in an environment's **···** menu in the [Projects overview](../guide/projects.md#the-projects-overview) starts it in that environment, and so does the `tinker here` verb in the [command palette](../guide/command-palette.md#verbs).

To act on a scratchpad, point at it in the sidebar and click its **⋯** button:

- **Open** opens it.
- **Rename…** asks for a new name.
- **Save to the Project folder as a file** writes it to the Project folder as a `.php` file (scratchpads of a Project only; see [Shared scratchpads](#shared-scratchpads)). Commit it to share it: {brand} doesn't commit.
- **Delete…** asks first, then deletes it. A deleted scratchpad can't be restored.

<DocsScreenshot name="code-scratchpad-menu" alt="The Scratchpads sidebar with the menu of the users scratchpad open: Open, Rename…, Save to the Project folder as a file and Delete…" caption="Actions for a scratchpad" light-only />

**Rename scratchpad…**, **Delete scratchpad…** and **Save to the Project folder as a file** are also in the command palette, where they act on the scratchpad you have open.

## Saved as you type

Your scratchpads are kept in {brand}'s own storage, not in your project. Each change is saved half a second after you stop typing, and before you close or switch tabs or leave {applet.code}, so there is nothing to save by hand.

## Shared scratchpads

A scratchpad that's useful to your whole team can live in the repository:

1. In the sidebar, open the **⋯** menu of a scratchpad under **Mine**.
2. Choose **Save to the Project folder as a file**.

{brand} writes it as a `.php` file named after the scratchpad, in a `code` folder next to the Project's [project file](../guide/projects.md#the-project-file), and says "Saved to the Project folder". If a file of that name is already there, it asks before replacing it. {brand} never stages or commits the file: that's up to you, as with any other change to your project.

Everyone who opens the Project sees the files there under **Shared in the project folder**, including the ones a teammate committed. Opening one shows "Shared from the Project folder: edits are saved only when you choose Save shared file." under its name. You can edit it and run it as it is. Once you've changed it, two buttons follow that line:

- **Save shared file** writes your changes to the file in the Project folder. Teammates get them once you commit it.
- **Save as personal copy** leaves the file as it was and turns your version into a scratchpad of your own, under **Mine**, in the same tab.

<DocsScreenshot name="code-shared" alt="The shared top-customers.php scratchpad with one line edited, the line under its name saying edits are saved only when you choose Save shared file, followed by Save shared file and Save as personal copy" caption="A shared scratchpad, edited" light-only />

Closing the tab without saving asks whether to discard your changes; the file in the Project folder stays as it is.

## The editor

The editor highlights PHP, and uses the font, size, tab size, line numbers, word wrap and completion settings in **Settings → Code editor** (see [Settings](../guide/settings.md#code-editor)). Start the code with `<?php` or not: both work.

As you type, it completes PHP's keywords and built-in functions, and the classes of the Project. A class completes to its short name, with its namespace beside it: you can write `Order` instead of `App\Models\Order` without a `use` statement, as in Laravel's `php artisan tinker`.

<DocsScreenshot name="code-completion" alt="The editor completing Ord with the Order model, OrderController and the ord function" caption="Completion in the editor" light-only />

After a run throws an exception in your code, the line it came from is marked in the editor until the next run (see [Exceptions](./runs.md#exceptions)).

| Action                     | macOS         | Windows and Linux     |
| -------------------------- | ------------- | --------------------- |
| Run the scratchpad         | <kbd>⌘↩</kbd> | <kbd>Ctrl+Enter</kbd> |
| Cancel the run             | <kbd>⌘.</kbd> | <kbd>Ctrl+.</kbd>     |
| Close the scratchpad's tab | <kbd>⌘W</kbd> | <kbd>Ctrl+W</kbd>     |
| Show or hide the sidebar   | <kbd>⌘B</kbd> | <kbd>Ctrl+B</kbd>     |

Run and Cancel work wherever the focus is in the scratchpad, the editor included. You can change every shortcut in Settings; the [keyboard shortcuts page](../shortcuts.md) lists the defaults.
