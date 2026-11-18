# The window

Every applet shares one window. The title bar runs across the top and the sidebar down the left, to the bottom of the window. The applet you're in fills a white panel to the right of the sidebar, with the status bar along its bottom.

<DocsScreenshot name="window" alt="The window on a production connection: the sidebar with shop · Production, Home and the applets by what they do, the title bar with a breadcrumb, the object tree, a table tab and the status bar with a red PRODUCTION badge" caption="The window" />

## The title bar

**The breadcrumb**, in the middle, says where you are. In {applet.database} it reads the applet, then the open connection, then the active tab, such as **{applet.database} / prod-eu / orders**. On Home it shows {brand}'s name, and on a page such as Settings, the page's name. In a narrow window each part shortens before anything else does; point at it to see the whole path.

On a **staging** or **production** environment, the whole title bar takes the environment's colour, so you can't miss where you are, and its text stays readable on it. Production is always red. On staging, a connection's own colour, when it has one, takes the place of the environment's. Local, development and testing environments keep the title bar's own colour. The colour follows the applet on screen: in {applet.database} it is the open connection's environment, and in the other applets the Project's environment, so a production connection open in {applet.database} doesn't colour them. While {applet.database} shows an open connection, the title bar also shows its pill, such as **shop-prod · Production**; point at it to read that a connection in that environment is open.

On macOS, drag the title bar to move the window; its empty space is the window's handle. On Windows and Linux it sits under the system's own title bar.

## The sidebar

The column on the left switches between the parts of {brand}. From top to bottom:

| Line                                           | What it does                                                                                                                               | Shortcut                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| The Project switcher, such as **shop · Local** | Shows the window's Project and environment, and changes them. [Projects and environments](./projects.md#the-project-switcher) explains it. | <kbd>⌥⌘P</kbd> / <kbd>Ctrl+Alt+P</kbd> |
| **Home**                                       | Goes to [Home](./home.md)                                                                                                                  | <kbd>⌥⌘0</kbd> / <kbd>Ctrl+Alt+0</kbd> |
| **{applet.database.descriptor}**               | The [{applet.database.title}](../database/index.md) applet                                                                                 | <kbd>⌥⌘1</kbd> / <kbd>Ctrl+Alt+1</kbd> |
| **{applet.code.descriptor}**                   | The [{applet.code.title}](../code/index.md) applet                                                                                         | <kbd>⌥⌘2</kbd> / <kbd>Ctrl+Alt+2</kbd> |
| **{applet.sites.descriptor}**                  | The [{applet.sites.title}](../sites/index.md) applet                                                                                       | <kbd>⌥⌘3</kbd> / <kbd>Ctrl+Alt+3</kbd> |
| **{applet.review.descriptor}**                 | The [{applet.review.title}](../review/index.md) applet                                                                                     | <kbd>⌥⌘4</kbd> / <kbd>Ctrl+Alt+4</kbd> |
| **{applet.deploy.descriptor}**                 | The [{applet.deploy.title}](../deploy/index.md) applet                                                                                     | <kbd>⌥⌘5</kbd> / <kbd>Ctrl+Alt+5</kbd> |
| **Search**, at the bottom                      | Opens the [command palette](./command-palette.md)                                                                                          | <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>      |
| **Notifications**                              | Lists your [notifications](#notifications), with the number you haven't read                                                               |                                        |
| **Settings**                                   | Opens [Settings](./settings.md)                                                                                                            | <kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd>      |

Each applet's line says what it does; its name, such as {applet.database}, shows in the title bar and at the top of the applet. The line you're on has a grey fill. Each applet keeps its state while you're away from it, so switching back finds everything as you left it. The applets are also in the command palette, under **Go to**. In a window narrower than about 900 pixels the sidebar shows icons only; point at one to see its words.

## Tabs

In {applet.database}, what you open opens in a tab: a table, a query, a SQL file, a structure editor. Each connection has its own set of tabs, and they come back when you open that connection again. {applet.code} has tabs of its own for its scratchpads; see [Scratchpads](../code/scratchpads.md).

| To…                                     | Do this                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| Close a tab                             | Click its **×**, or press <kbd>⌘W</kbd> / <kbd>Ctrl+W</kbd>                          |
| Reopen the tab you closed last          | <kbd>⇧⌘T</kbd> / <kbd>Ctrl+Shift+T</kbd>                                             |
| Go to the next or previous tab          | <kbd>⌃⇥</kbd> and <kbd>⌃⇧⇥</kbd> / <kbd>Ctrl+Tab</kbd> and <kbd>Ctrl+Shift+Tab</kbd> |
| Close other tabs, or those to the right | Right-click a tab: **Close other tabs**, **Close tabs to the right**                 |
| Keep a tab at the front                 | Right-click it and choose **Pin tab**; **Unpin tab** undoes it                       |

A tab with unsaved changes shows a dot in place of its **×** until you point at it, and a pinned tab has no **×**. When there are more tabs than fit, **More tabs** at the end of the strip lists them all, and lets you split or close the pane. With **Reopen my tabs** on (**Settings → General**, under **When {brand} opens**), your tabs are still there the next time you start {brand}.

## Split panes

Split the tab area to see two tabs side by side, such as a query next to the table it changes. A window shows at most four panes, each with its own row of tabs.

| To…                           | Do this                                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Split the tab into a new pane | <kbd>⌘\\</kbd> / <kbd>Ctrl+\\</kbd> to split right, or right-click the tab and choose **Split right** or **Split down** |
| Move a tab to another pane    | Drag it onto the pane, or onto a pane's edge to split it there; or right-click it and choose **Move tab to next pane**  |
| Go to a pane                  | <kbd>⌘1</kbd>–<kbd>⌘4</kbd> / <kbd>Ctrl+1</kbd>–<kbd>Ctrl+4</kbd>, or **Focus next pane** in the command palette        |
| Close a pane                  | **Close pane** in **More tabs**: its tabs move to the pane beside it                                                    |

Drag the line between two panes to resize them. When the window is too narrow for its panes side by side, it shows one at a time, with a list to choose the pane to show.

## The sidebar and panels

Around its tabs, {applet.database} has a sidebar on the left, a right panel and a bottom panel. The sidebar holds the object tree; the right panel, a card beside your tabs, holds the snippets, the query history, saved queries and the row detail, as a row of choices along its top (such as **Snippets** and **History**); the bottom panel holds the console log and the jobs list, as tabs along its top. Either panel's close button (**Close the right panel** or **Close the bottom panel**) hides it.

| Panel        | Show or hide it                        |
| ------------ | -------------------------------------- |
| Sidebar      | <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd>      |
| Right panel  | <kbd>⌥⌘B</kbd> / <kbd>Ctrl+Alt+B</kbd> |
| Bottom panel | <kbd>⌘J</kbd> / <kbd>Ctrl+J</kbd>      |

Drag the edge of the sidebar or a panel to resize it. {brand} remembers the sizes.

## The status bar

The bar along the bottom of the applet's panel shows the state of what you're working on. Its items appear only when they apply:

| Item                      | Where | What it shows                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The environment badge** | Left  | The open connection's environment. On staging and production it's outlined in the environment's colour, with a ringed dot; on production it's always red and reads **PRODUCTION**. On the others its dot takes the connection's own colour, if it has one. Point at it for the connection's environment, which safe mode's default and the window colour follow. |
| **The safe mode level**   | Left  | A lock and the connection's safe mode level, such as **Confirm writes**. Click it to change the level for this connection. See [Safe mode](../database/safety.md).                                                                                                                                                                                               |
| **Jobs**                  | Right | How many imports, exports or backups are running. Click it for the **Jobs** panel. It's hidden while nothing runs.                                                                                                                                                                                                                                               |

The environment badge and the safe mode level belong to {applet.database} and show while a connection is open there.

<DocsScreenshot name="status-bar" alt="The bottom of the window: the status bar with the PRODUCTION badge and Confirm writes on the left" caption="The status bar" light-only />

## Notifications

When a long job such as a backup or a restore finishes, {brand} lists it under **Notifications** at the bottom of the sidebar, with the number you haven't read; while the sidebar shows icons only, a dot on the bell says there's something unread. Click **Notifications** to see the list, newest first, from any screen. Click a notification to mark it read and, when it points at something (it shows a chevron), to open it; **Mark all read** clears the count. **Show notifications** in the command palette opens the list too.

<DocsScreenshot name="notifications" alt="The bottom of the sidebar: Search, Notifications with the number unread, and Settings, with the notifications list open beside it" caption="The notifications list" light-only />

While the window has the focus, a new notification also shows for a moment in the corner, as one line: its title, with a button such as **Open** when it points at something. Its details are in the **Notifications** list. While no {brand} window is focused, your operating system shows it instead; turn that off with **When a long job finishes** in **Settings → General**, under **Notifications**. Notifications never contain passwords.

## More than one window

**New window** (<kbd>⇧⌘N</kbd> / <kbd>Ctrl+Shift+N</kbd>) opens another window. Each window has its own applet, connection, tabs, Project and environment, so you can keep production in one window and your local copy in another.
