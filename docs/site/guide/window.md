# The window

Every applet shares one window. The title bar runs across the top and the applet rail down the left, to the bottom of the window. The applet you're in fills the rest, with the status bar along its bottom.

<DocsScreenshot name="window" alt="The window on a production connection: the title bar with the shop Project, the Production environment and a breadcrumb, the applet rail, the object tree, a table tab and the status bar with a red PRODUCTION badge" caption="The window" />

## The title bar

From left to right:

- **The Project picker and the environment picker.** They show which Project and environment this window works in, and let you change them. Each window has its own. [Projects and environments](./projects.md#the-pickers) explains them.
- **The breadcrumb**, in the middle: where you are. In {applet.database} it reads the applet, then the open connection, then the active tab, such as **{applet.database} / prod-eu / orders**. On Home it shows {brand}'s name. In a narrow window each part shortens before anything else does; point at it to see the whole path.
- **Search or run a command**, on the right, opens the [command palette](./command-palette.md). Its shortcut is shown in the field: <kbd>⌘K</kbd> on macOS, <kbd>Ctrl+K</kbd> on Windows and Linux.

On a **staging** or **production** environment, the whole title bar is tinted in the environment's colour and a solid line in that colour runs along the top of the window, so you can't miss where you are. Production is always red. On staging, a connection's own colour, when it has one, takes the place of the environment's. Local, development and testing environments get no tint and no line. When the colour comes from an open connection, the title bar also shows its pill, such as **shop-prod · Production**, in every applet and on Home, so the colour always says why; point at it to read that a connection in that environment is open.

On macOS, drag the title bar to move the window; its empty space is the window's handle. On Windows and Linux it sits under the system's own title bar.

## The applet rail

The column on the far left switches between the parts of {brand}:

| Tile                         | What it does                                               | Shortcut                               |
| ---------------------------- | ---------------------------------------------------------- | -------------------------------------- |
| The {brand} mark, at the top | Goes to [Home](./home.md)                                  | <kbd>⌥⌘0</kbd> / <kbd>Ctrl+Alt+0</kbd> |
| **{applet.database}**        | The [{applet.database.title}](../database/index.md) applet | <kbd>⌥⌘1</kbd> / <kbd>Ctrl+Alt+1</kbd> |
| **{applet.code}**            | The [{applet.code.title}](../code/index.md) applet         | <kbd>⌥⌘2</kbd> / <kbd>Ctrl+Alt+2</kbd> |
| **{applet.sites}**           | The [{applet.sites.title}](../sites/index.md) applet       | <kbd>⌥⌘3</kbd> / <kbd>Ctrl+Alt+3</kbd> |
| **{applet.review}**          | The [{applet.review.title}](../review/index.md) applet     | <kbd>⌥⌘4</kbd> / <kbd>Ctrl+Alt+4</kbd> |
| **{applet.deploy}**          | The [{applet.deploy.title}](../deploy/index.md) applet     | <kbd>⌥⌘5</kbd> / <kbd>Ctrl+Alt+5</kbd> |
| The gear, at the bottom      | Opens [Settings](./settings.md)                            | <kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd>      |

The tile you're on is filled and marked at the rail's edge. Each applet keeps its state while you're away from it, so switching back finds everything as you left it. The applets are also in the command palette, under **Go to**.

## Tabs

In {applet.database}, what you open opens in a tab: a table, a query, a SQL file, a structure editor. Each connection has its own set of tabs, and they come back when you open that connection again. {applet.code} has tabs of its own for its scratchpads; see [Scratchpads](../code/scratchpads.md).

| To…                                     | Do this                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| Close a tab                             | Click its **×**, or press <kbd>⌘W</kbd> / <kbd>Ctrl+W</kbd>                          |
| Reopen the tab you closed last          | <kbd>⇧⌘T</kbd> / <kbd>Ctrl+Shift+T</kbd>                                             |
| Go to the next or previous tab          | <kbd>⌃⇥</kbd> and <kbd>⌃⇧⇥</kbd> / <kbd>Ctrl+Tab</kbd> and <kbd>Ctrl+Shift+Tab</kbd> |
| Close other tabs, or those to the right | Right-click a tab: **Close other tabs**, **Close tabs to the right**                 |
| Keep a tab at the front                 | Right-click it and choose **Pin tab**; **Unpin tab** undoes it                       |

A tab with unsaved changes shows a dot in place of its **×** until you point at it, and a pinned tab has no **×**. When there are more tabs than fit, **More tabs** at the end of the strip lists them all, and lets you split or close the pane. With **Restore tabs on startup** on (**Settings → General**), your tabs are still there the next time you start {brand}.

## The sidebar and panels

Around its tabs, {applet.database} has a sidebar on the left, a right panel and a bottom panel. The sidebar holds the object tree; the right panel holds the query history, saved queries and the row detail; the bottom panel holds the console log and the jobs list. A panel with several parts shows them as tabs along its top, and its close button (**Close the right panel** or **Close the bottom panel**) hides it.

| Panel        | Show or hide it                        |
| ------------ | -------------------------------------- |
| Sidebar      | <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd>      |
| Right panel  | <kbd>⌥⌘B</kbd> / <kbd>Ctrl+Alt+B</kbd> |
| Bottom panel | <kbd>⌘J</kbd> / <kbd>Ctrl+J</kbd>      |

Drag the edge of the sidebar or a panel to resize it. {brand} remembers the sizes.

## The status bar

The bar along the bottom of the applet, to the right of the rail, shows the state of what you're working on. Its items appear only when they apply:

| Item                      | Where | What it shows                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The environment badge** | Left  | The open connection's environment. On staging and production it's outlined in the environment's colour, with a ringed dot; on production it's always red and reads **PRODUCTION**. On the others its dot takes the connection's own colour, if it has one. Point at it for the connection's environment, which safe mode's default and the window colour follow. |
| **The safe mode level**   | Left  | A lock and the connection's safe mode level, such as **Confirm writes**. Click it to change the level for this connection. See [Safe mode](../database/safety.md).                                                                                                                                                                                               |
| **Jobs**                  | Right | How many imports, exports or backups are running. Click it for the **Jobs** panel. It's hidden while nothing runs.                                                                                                                                                                                                                                               |
| **Notifications**         | Right | A bell, with the number of notifications you haven't read. Click it for the list (see below).                                                                                                                                                                                                                                                                    |

The environment badge and the safe mode level belong to {applet.database} and show while a connection is open there.

<DocsScreenshot name="status-bar" alt="The bottom of the window: the status bar with the PRODUCTION badge and Confirm writes on the left, and the notifications list open above the bell on the right" caption="The status bar, with the notifications list open" light-only />

## Notifications

When a long job such as a backup or a restore finishes, {brand} lists it under the bell in the status bar, with the number you haven't read. Click the bell to see the list, newest first. Click a notification to mark it read and, when it points at something (it shows a chevron), to open it; **Mark all read** clears the count. Run **Show notifications** from the command palette to see the list from anywhere.

While the window has the focus, a new notification also shows for a moment in the corner, with **Open** when it points at something. While no {brand} window is focused, your operating system shows it instead; turn that off with **System notifications** in **Settings → General**. Notifications never contain passwords.

## More than one window

**New window** (<kbd>⇧⌘N</kbd> / <kbd>Ctrl+Shift+N</kbd>) opens another window. Each window has its own applet, connection, tabs, Project and environment, so you can keep production in one window and your local copy in another.
