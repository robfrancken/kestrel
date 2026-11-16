# Home

Home is where {brand} opens: your Project at a glance, with how each tool stands, what needs you and what happened lately.

## Getting there

- {brand} always opens on Home. The tabs you had open last time are still there, behind it.
- Click **Home** in the sidebar on the left.
- Press <kbd>⌥⌘0</kbd> on macOS or <kbd>Ctrl+Alt+0</kbd> on Windows and Linux, or run **Go to Home** from the command palette.

To go back to your tabs, click **{applet.database.descriptor}** in the sidebar, or press <kbd>⌥⌘1</kbd> / <kbd>Ctrl+Alt+1</kbd>. Opening something from Home takes you to it.

## What it shows

<DocsScreenshot name="home" alt="Home for shop: its three environments, a row for each tool saying how it stands, and the three latest things that happened" caption="Home" />

Home is about the window's [Project](./projects.md), the one the switcher at the top of the sidebar shows.

- **At the top**: the Project's name, its folder and how many environments it has, and **Project**, which opens the [Projects overview](./projects.md#the-projects-overview).
- **One notice**, only when something needs you, such as a deploy that failed or one waiting for your approval. Its button takes you to it.
- **A count for each tool** that has one, such as **Databases**, **Sites running**, **Pull requests** or **Commits behind**. Click one to open that tool.
- **A card for each environment**, with **Working here** on the one you're in.
- **Jump back in**: one row per tool, saying how it stands, such as where its site runs, how many pull requests wait for you to test, or how the last deploy went. Click a row to open that tool.
- **Activity**: the newest things that happened in the Project, and **Timeline**, which opens its [timeline](./projects.md#the-project-timeline).

## The first time

Until you have a Project, Home welcomes you, and the switcher says **No Project yet**:

<DocsScreenshot name="home-first-run" alt="Welcome to {brand}: Open a project folder, Add a database, and a line saying everything stays on this computer" caption="Home, the first time" />

- **Open a project folder**: {brand} looks inside the folder and finds its databases, site and servers. See [Projects](./projects.md).
- **Add a database**: opens the connection form. PostgreSQL, MySQL, MariaDB, SQLite and more. [Getting started](../getting-started.md) walks you through it.
- **Bring your connections**: shows only when {brand} finds connections saved in other apps on this computer, and names the apps. See [Switching to {brand}](../database/migrate/tableplus.md).

Everything stays on this computer, and you need no account.

Once you have Projects but none is picked in a window, Home lists them instead, each with its folder and a dot per environment. Click one to work in it, or use **Open a project folder…** under the list.
