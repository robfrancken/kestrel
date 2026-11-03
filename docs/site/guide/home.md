# Home

Home is where {brand} opens: one place to see your Projects, databases, servers and recent activity, and to jump into any of them.

## Getting there

- {brand} always opens on Home. The tabs you had open last time are still there, behind it.
- Click the {brand} mark at the top of the applet rail on the left.
- Press <kbd>⌥⌘0</kbd> on macOS or <kbd>Ctrl+Alt+0</kbd> on Windows and Linux, or run **Go to Home** from the command palette.

To go back to your tabs, click **{applet.database}** in the rail, or press <kbd>⌥⌘1</kbd> / <kbd>Ctrl+Alt+1</kbd>. Opening something from Home takes you to it.

## What it shows

<DocsScreenshot name="home" alt="Home with three Projects, four databases with their environments, recent activity for shop, and one server" caption="Home" />

At the top, **Search or run a command** opens the [command palette](./command-palette.md) (<kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>), **Open folder as Project…** opens a codebase's folder as a Project, and **New connection** adds a connection.

| Section             | What's in it                                                                                                             | Click a card or row to…                                                                                                            | Section link     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **Projects**        | Each Project with its folder, its environments, how many databases and servers it links, and when it last had activity   | open the [Projects overview](./projects.md#the-projects-overview); **Use in this window** on a card makes it this window's Project | **All Projects** |
| **Databases**       | Your saved connections, the ones you opened most recently first: engine, name, where it points, environment, when opened | open the connection                                                                                                                | **Show all**     |
| **Recent activity** | The ten newest events across your Projects: what happened, in which environment, and when                                | open the Project's [timeline](./projects.md#the-project-timeline)                                                                  | **Timeline**     |
| **Servers**         | Your saved [servers](./servers.md), with their address and environment                                                   | edit the server in **Settings → Servers**                                                                                          | **Add server**   |

Recent activity sits beside Databases in a wide window and below it in a narrow one. The Databases section shows twelve connections at first; **Show all** lists the rest. The connection you have open is selected, and your current Project is marked **Active**. Point at a Project's card for **Open in editor** and **Timeline**; a Project whose folder has moved says **Folder not found**, and **Locate folder…** lets you point it at the folder's new place. Recent activity appears only once something has happened. A section with nothing in it says so, with a button to add the first one.

## The first time

The first time you open {brand}, Home welcomes you with three ways to start:

<DocsScreenshot name="home-first-run" alt="Welcome to {brand}: three cards, Connect a database with New connection, Import connections with Import from other apps…, and Open a folder as a Project with Open folder as Project…, and the shortcuts for the command palette and Home" caption="Home, the first time" />

- **Connect a database**: **New connection** opens the connection form. PostgreSQL, MySQL, MariaDB or SQLite; paste a connection URL or fill in the details. [Getting started](../getting-started.md) walks you through it.
- **Import connections**: **Import from other apps…** brings them over from TablePlus, DBeaver, Beekeeper Studio or Sequel Ace. Nothing leaves your computer. See [Switching to {brand}](../database/migrate/tableplus.md).
- **Open a folder as a Project**: **Open folder as Project…** opens a codebase's folder as a [Project](./projects.md), to group its databases, servers and environments, with safety rules for production.

Under them, Home reminds you of two shortcuts: <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd> to search or run any command, and <kbd>⌥⌘0</kbd> / <kbd>Ctrl+Alt+0</kbd> to come back Home.
