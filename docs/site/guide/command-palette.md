# Command palette and keyboard

Every action in {brand} is a command, and every command can have a keyboard shortcut. The command palette finds and runs any of them, so you can do almost everything without leaving the keyboard.

## The command palette

Press <kbd>⌘K</kbd> on macOS or <kbd>Ctrl+K</kbd> on Windows and Linux, or click **Search** at the bottom of the sidebar. Type part of a name; the match is fuzzy, so `newq` finds **New query tab**. The applets' commands come under **Actions**, each with its category on the right; {brand}'s own keep their groups, such as **Window** and **Tabs**. Each shows its shortcut, if it has one.

<DocsScreenshot name="command-palette" alt="The command palette with the scope shop · Staging at the top, the verbs connect, open name, timeline and tinker here first, then commands by category" caption="The command palette" />

- <kbd>↑</kbd> and <kbd>↓</kbd> move, <kbd>Enter</kbd> runs or opens the highlighted row, <kbd>Escape</kbd> closes the palette.
- Start with `>` to list commands only.
- The palette lists only commands that make sense where you are. Commands that need an open connection, for example, appear once one is open.
- At the top, the palette names where its commands act: the window's Project and environment, such as **shop · Staging**, or the open connection's environment.

### Things, by name

Type a name and the palette finds your databases, sites, scratchpads and Servers too. A [Project is a workspace](./projects.md): the window's Project's things come first, under **Go to**, with their applet on the right. Those that belong to another Project, or, with a Project open, to none, come under **In other Projects**, with the Project's name and **Switches Project**. Choose one and the window switches to that Project first, a message says so, and then it opens.

### Verbs

When the window has a Project, the palette lists **verbs** first under **Actions**, each with the environment it acts in: short words that act on the window's Project environment. The environment is the one in the sidebar's [Project switcher](./projects.md#the-project-switcher).

| Verb                               | What it does                                                                                                            |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `connect`                          | Opens the environment's database connection in {applet.database}.                                                       |
| `open ‹name›`                      | Finds a table or other object by name in that connection, such as `open users`, opening the connection first if needed. |
| `timeline`                         | Shows the Project's [timeline](./projects.md#the-project-timeline), filtered to the environment.                        |
| `tinker here`                      | Starts a new scratchpad in {applet.code}, in this environment.                                                          |
| `start site`                       | Starts the environment's site in {applet.sites}.                                                                        |
| `open site`                        | Opens the environment's site in {applet.sites}.                                                                         |
| `run branch ‹branch name›`         | Opens the Run branch dialog in {applet.sites} for that branch of the environment's site.                                |
| `deploy`                           | Opens the Deploy sheet in {applet.deploy} for the environment, with its branch.                                         |
| `roll back`                        | Shows the environment's releases in {applet.deploy}, to roll back to one.                                               |
| `open deploys`                     | Opens the environment's page in {applet.deploy}.                                                                        |
| `test ‹pr number, link or branch›` | Starts testing that pull request in {applet.review}.                                                                    |

When the environment has several connections, or none yet, `connect` and `open` take you to the Project overview to choose or link one. When a verb needs something the environment doesn't have yet, the palette offers that step instead, such as **Link a connection to shop · Staging…**, which opens the Project overview at that environment.

## Open Anything

To find a table, a saved query or a connection by name, use Open Anything: <kbd>⌘P</kbd> / <kbd>Ctrl+P</kbd>. Typing `>` there switches to the command palette. [Navigation](../database/navigation.md#open-anything) explains it.

## Links

Many actions that hand work from one part of {brand} to another can be shared as a link. **Copy link** beside a hand-off in an environment's **···** menu in the [Project overview](./projects.md#the-projects-overview) puts one on the clipboard, and entries in the [Project timeline](./projects.md#the-project-timeline) and in [notifications](./window.md#notifications) can carry one.

A link names the Project by the `name` in its project file and the environment by its key, and carries what the action needs, such as a query. It never carries a password, a token or a connection's address: whoever opens it uses their own connections and servers.

Opening a link from outside {brand} (from a chat, a ticket, or your system's notifications) always asks first. **Open this link?** names the applet, the Project and the environment and what will open, such as **In {applet.database} · shop · Staging: a query tab with this SQL, ready to show its plan.**, and shows what the link carries as plain text.

<DocsScreenshot name="link-sheet" alt="The Open this link? dialog asking to open the Project timeline of shop · Production, with Cancel and Open" caption="Open this link?" light-only />

- Nothing opens until you press its button, such as **Open in {applet.database}**, and what opens never runs on its own: you check it, then press its own button.
- If you have several Projects with that name, or the environment has several connections that fit, it asks which one. If it has none, it says so, such as **No site is linked to shop · Staging.**, and offers to link one, such as **Link a site in shop…**, which opens the Project overview.
- {brand} refuses a link to anything that can't be opened from a link, or one that is malformed or too large, and says why: **This link can't be opened**.

Links from inside {brand}, such as a timeline entry or a notification, open at once, after the same checks.

## Keyboard shortcuts

Each command's shortcut shows next to it in the palette and in the menus. [Keyboard shortcuts](../shortcuts.md) lists every default. A few to start with:

| Shortcut                               | Command              |
| -------------------------------------- | -------------------- |
| <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>      | Show command palette |
| <kbd>⌘P</kbd> / <kbd>Ctrl+P</kbd>      | Open Anything        |
| <kbd>⌥⌘0</kbd> / <kbd>Ctrl+Alt+0</kbd> | Go to Home           |
| <kbd>⌥⌘1</kbd> / <kbd>Ctrl+Alt+1</kbd> | {applet.database}    |
| <kbd>⌥⌘2</kbd> / <kbd>Ctrl+Alt+2</kbd> | {applet.code}        |
| <kbd>⌥⌘P</kbd> / <kbd>Ctrl+Alt+P</kbd> | Switch Project…      |
| <kbd>⌥⌘N</kbd> / <kbd>Ctrl+Alt+N</kbd> | Switch environment…  |
| <kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd>      | Open settings        |

To change a shortcut, or give one to a command that has none, open **Settings → Keyboard shortcuts** (see [Settings](./settings.md#keyboard-shortcuts)). Your changes go with **Export settings**, so you can take them to another computer.
