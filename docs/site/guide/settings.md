# Settings

Open settings with <kbd>⌘,</kbd> on macOS or <kbd>Ctrl+,</kbd> on Windows and Linux, with **Settings** at the bottom of the sidebar, or from the **File** menu. Settings is a page in the main area: <kbd>Esc</kbd>, **Home** or an applet in the sidebar takes you back to where you were. Changes apply straight away; there's no Save button.

- The pages are listed on the left, in five groups: **You** (General, Appearance, Code editor, Keyboard shortcuts, Accounts), **Safety and privacy** (Protected environments, Privacy and diagnostics, Network), **Projects and servers** (Servers, Sync), **Tools** (one page for each of {applet.database}, {applet.code}, {applet.sites}, {applet.review} and {applet.deploy}) and **AI** (AI, Agents). Click one to show it.
- A tool's page holds several sections, with **On this page** links to each at the top. {applet.database}'s page holds Safety, Connections, Query parameters, Data grid, Query plans, Snippets, History, Import and export, Snapshots and Drivers.
- Settings you rarely change fold under a **More: …** line that names them. Click it to show them.
- **Find a setting**, above the list, finds a setting by its name or its key, across every page, folded ones included.
- A setting you've changed shows a reset button (the circular arrow), which puts back its default. It goes once the value is the default again.
- **Export settings** and **Import settings…**, at the bottom of the list, save your settings to a `settings.json` file and load them on another computer. An import changes nothing if any value in the file is wrong, and tells you which one. Otherwise it first lists every value it would change, old and new, with safety settings flagged and listed first, and changes nothing until you apply them. Settings specific to each computer, such as program paths, ports, the log level and the update channel, are never imported: the list shows the ones the file would have changed under **Not imported: specific to each computer**. Your keyboard shortcuts go with them; passwords never do, because settings hold none.

## General

<DocsScreenshot name="settings-general" alt="Settings, General section: Restore tabs on startup, Confirm closing a tab with an open transaction, Check for updates, Update channel, Editor command and System notifications" caption="Settings: General" />

| Setting                                            | What it does                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Language**                                       | The language of menus, dialogs and messages. **System** follows your operating system. Your data is never translated. English is the only language so far: see [Translating](../contributing/translating.md).                                                                                                                                                |
| **Restore tabs on startup**                        | When {brand} starts, reopen the tabs each window had open when it last closed. Off starts each window without tabs, except query files with unsaved changes: those always come back.                                                                                                                                                                         |
| **Confirm closing a tab with an open transaction** | Ask before closing a query tab whose transaction hasn't been committed or rolled back. Off closes the tab without asking, and the server rolls the transaction back.                                                                                                                                                                                         |
| **Check for updates**                              | Ask GitHub for a newer version shortly after {brand} starts and every 6 hours. Where {brand} can update itself, it downloads the new version in the background and offers a restart; other installs get a notification with a link to the release. Off means {brand} never checks. Flatpak and AUR installs never check: their package manager updates them. |
| **Update channel**                                 | **Stable** or **Beta**. Beta gets new versions earlier, with more risk of bugs. Applies to this computer only. Going back to Stable keeps the beta you have until a newer stable version comes out.                                                                                                                                                          |
| **Editor command**                                 | How {brand} opens a file from a hand-off or a link in your editor. While it's empty, those links don't work. Applies to this computer only. See [Opening files in your editor](#opening-files-in-your-editor).                                                                                                                                               |
| **System notifications**                           | When a long job such as a backup finishes while no {brand} window is focused, your operating system shows a notification. Off or on, they're always listed under **Notifications** in the sidebar.                                                                                                                                                           |
| **Project timeline**                               | How long each Project keeps its [timeline](./projects.md#the-project-timeline) of approvals and changes: days, and at most how many entries (90 days, 5,000 entries by default). It stays on this computer. Lowering either deletes older entries for good.                                                                                                  |

### Opening files in your editor

Some hand-offs and links open a file in your own editor, at the right line: a file a failed deploy names, for example. {brand} runs the **Editor command** you set, without a shell: it splits the command into words (quotes group words), and replaces `{path}`, `{line}` and `{column}` in each word, so a path with spaces or shell characters stays one argument. Without `{path}`, the path is added at the end.

| Editor       | Editor command                   |
| ------------ | -------------------------------- |
| VS Code      | `code -g {path}:{line}:{column}` |
| PhpStorm     | `phpstorm --line {line} {path}`  |
| Sublime Text | `subl {path}:{line}`             |

A path relative to a Project, or on a server, opens the same file in the Project's folder; {brand} never opens a file outside that folder this way. If no command is set, {brand} offers to set one.

## Appearance

How {brand} looks: its light and dark themes, the shape of its controls, and how much fits on screen.

<DocsScreenshot name="settings-appearance" alt="Settings, Appearance section scrolled to the Dark theme cards: Graphite, Indigo night, Glacier, Plum, High contrast dark, Solarized dark, Nord, Dracula-style and a custom theme, Midnight, then Import VS Code theme…, New from current… and Open themes folder" caption="Settings: Appearance" />

| Setting                 | What it does                                                                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Theme**               | **System**, **Light** or **Dark**, in every window. System follows your operating system's light or dark mode, and switches when it does.       |
| **Shape**               | Corners of controls, menus and dialogs in every window. **Crisp** keeps them tight; **Soft** rounds them more. Each is a card showing the look. |
| **Light theme**         | The theme used in light mode, and in system mode while your operating system is light.                                                          |
| **Dark theme**          | The theme used in dark mode, and in system mode while your operating system is dark.                                                            |
| **Density**             | Spacing of rows, lists and controls in every window. **Compact** fits more on screen; **Comfortable** gives each row more room.                 |
| **Interface font size** | Text size of menus, lists and dialogs in every window, in pixels. The SQL editor and the data grid have their own font sizes.                   |
| **Reduce motion**       | Turn off animations in every window, even when your operating system allows them. Off follows your operating system's reduce-motion setting.    |

To switch between light and dark quickly, run **Toggle light and dark theme (stops following the system)** from the command palette. It sets Theme to Light or Dark, so the app no longer follows the system until you set Theme back to System.

### Themes

Each theme is a card: a small window drawn in the theme's own colours. Click a card to use it. {brand} comes with these:

| Light                                                                                                   | Dark                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Graphite Light** (the default), **Daylight**, **Paper**, **High contrast light**, **Solarized light** | **Graphite** (the default), **Indigo night**, **Glacier**, **Plum**, **High contrast dark**, **Solarized dark**, **Nord**, **Dracula-style** |

Every theme keeps production unmistakable: its colour is always red.

### Custom themes

Your own themes sit among the built-in ones, marked **Custom**. A custom theme is a JSON file in the `themes` folder of [{brand}'s data folder](../faq.md#where-is-my-data-stored). It starts from a built-in theme and changes only the colours you list:

```json
{
  "version": 1,
  "name": "Midnight",
  "kind": "dark",
  "extends": "nord",
  "tokens": { "primary": "#88c0d0" },
  "editor": { "keyword": "#bf99b8" }
}
```

Under the cards:

- **Import VS Code theme…** reads a VS Code colour theme (a `.json` file, or a `.vsix` extension) and converts it. A preview shows the converted theme and any problems; choose its **Name** and **File name**, then **Save**. Nothing in the file is run. This needs the desktop app.
- **New from current…** writes the theme you're using as a new file in the themes folder, to start from.
- **Open themes folder** shows the folder in your file manager.
- **Delete theme…**, on a custom theme's card, deletes its file, after asking.

{brand} picks up changes to the files as you save them. It checks each custom theme and lists any problems on its card: text without enough contrast to read, a colour it can't read, a setting it doesn't know, or a production colour that isn't red. A theme with problems still works, but environment colours that break the rules are replaced by the base theme's. If a file stops being valid JSON, {brand} keeps using its last good version.

## Code editor

The SQL editor in {applet.database}, and how its statements run.

<DocsScreenshot name="settings-editor" alt="Settings, Code editor page: Editor font size, Autocomplete, how statements run, and More: the font, tab size, line numbers, word wrap, key bindings and keyword case" caption="Settings: Code editor" light-only />

| Setting                          | What it does                                                                                                                                                                                                                                                                |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Editor font family**           | Font of the SQL editor, the DDL views in {applet.database} and the {applet.code} PHP editor: the name of a font installed on this computer. Leave empty to use Geist Mono, the default.                                                                                     |
| **Editor font size**             | Text size in the SQL editor, the DDL views in {applet.database} and the {applet.code} PHP editor, in pixels.                                                                                                                                                                |
| **Tab size**                     | Spaces per indentation level in the SQL editor and the {applet.code} PHP editor, and how far Format SQL indents.                                                                                                                                                            |
| **Line numbers**                 | Show line numbers in the SQL editor, the DDL views in {applet.database} and the {applet.code} PHP editor.                                                                                                                                                                   |
| **Word wrap**                    | Wrap long lines in the SQL editor and the {applet.code} PHP editor instead of scrolling sideways.                                                                                                                                                                           |
| **Autocomplete**                 | Suggest completions as you type: keywords and the connected database's tables and columns in the SQL editor; keywords, functions and the Project's classes in the {applet.code} PHP editor.                                                                                 |
| **Key bindings**                 | **Default**, or **Vim** for Vim's normal, insert and visual modes in the SQL editor. Shortcuts bound to commands keep working. See [Vim mode](../database/sql-editor.md#vim-mode).                                                                                          |
| **Keyword case when formatting** | How Format SQL writes keywords such as `SELECT`: **UPPER CASE**, **lower case** or **Keep as typed**. It applies the next time you format; text already in the editor stays as it is.                                                                                       |
| **Stop on error**                | When you run several statements at once, stop at the first one that fails. Off runs the rest anyway. Applies to every connection.                                                                                                                                           |
| **Statement timeout**            | Cancel a statement still running after this many seconds, on every connection. 0 means no limit: statements run until they finish or the server stops them. A lower limit applies from the next statement; a higher one, or 0, applies to sessions opened after the change. |

## Data grid

<DocsScreenshot name="settings-grid" alt="Settings, Data grid section: Grid font family, Grid font size, NULL text, Page size, Row numbers and Alternate row shading" caption="Settings: Data grid" light-only />

| Setting                   | What it does                                                                                                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Grid font family**      | Font of the data grid in query results and table tabs: the name of a font installed on this computer. Leave empty to use Geist Mono, the default.                       |
| **Grid font size**        | Text size in the data grid of query results and table tabs, in pixels.                                                                                                  |
| **NULL text**             | What a NULL cell shows in query results and table tabs. Only the display changes: the value stays NULL.                                                                 |
| **Page size**             | Rows loaded per page when you browse a table (1,000 by default). A table tab whose page size you changed keeps its own.                                                 |
| **Row numbers**           | Show a row number column in query results and table tabs.                                                                                                               |
| **Alternate row shading** | Shade every other row in query results and table tabs.                                                                                                                  |
| **Maximum result rows**   | Stop reading a query result after this many rows, on every connection; the rest stays on the server. 0 means no limit, which can use a lot of memory on a large result. |

## Connections

<DocsScreenshot name="settings-connections" alt="Settings, Connections section: Connect timeout, SSH keepalive and Maximum sessions per connection" caption="Settings: Connections" light-only />

| Setting                             | What it does                                                                                                                                                                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Connect timeout**                 | Seconds to wait for a database or SSH host to answer before connecting fails. Applies to every connection, from its next connect or test.                                                                                                                                                                     |
| **SSH keepalive**                   | Seconds between keepalive messages on SSH tunnels, so firewalls don't drop a tunnel that sits idle. A tunnel that misses three replies reconnects. Applies to tunnels opened after the change.                                                                                                                |
| **Maximum sessions per connection** | Database sessions one open connection keeps at once; each query tab uses its own. At the limit, the session of the query tab idle the longest closes, with its temporary tables and session settings. One that is running or in a transaction never closes. If every session is busy, a new one opens anyway. |

## Safety

How careful {applet.database} is with SQL. [Safe mode](../database/safety.md) explains the levels.

<DocsScreenshot name="settings-safety" alt="Settings, Safety section: the default safe mode for each environment, and Type the connection name on production" caption="Settings: Safety" light-only />

| Setting                                    | What it does                                                                                        |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| **Default safe mode per environment**      | The level used by connections whose safe mode is **Use environment default**, for each environment. |
| **Type the connection name on production** | Destructive statements on a production connection ask you to type the connection's name first.      |

Lowering the production default asks you first, and turning it off asks you to type `production`.

## Protected environments

How careful {brand} is before a risky action outside SQL, such as running code, deploying or creating a server: a rung of [the safety ladder](./safety.md) for each environment and kind of action.

<DocsScreenshot name="settings-protection" alt="Settings, Protected environments: Local, Development, Testing, Staging and Production to choose from, then for Production a row for each kind of action that reads as a sentence, each with how careful to be, Code runs start read-only, and Reset to defaults" caption="Settings: Protected environments" light-only />

Choose an environment at the top; Production is shown first. Its rows then read as sentences: "In Production, before {brand}… changes data", "… deletes or drops something", "… runs your code", "… deploys", "… sets up a server". **What each choice means**, under them, explains the choices.

| Setting or action             | What it does                                                                                                                                                                                                                                                               |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **How careful, per action**   | For the chosen environment and each kind of action: **Allow**, **Confirm**, **Preview first**, **Type the name** or **Block**. A choice looser than the default says so.                                                                                                   |
| **Code runs start read-only** | For the chosen environment: {applet.code}'s runs start at the **Read-only** [run level](../code/query-lens.md#run-levels), where the database refuses writes, until you allow writes. On by default for production; turned off there, it says **Looser than the default**. |
| **Reset to defaults**         | Puts the whole ladder back to its defaults.                                                                                                                                                                                                                                |
| **Team floors**               | With a Project chosen, the rungs its project file sets for each of its environments, and where each rung in force comes from. Read-only: edit the project file to change them.                                                                                             |

SQL in {applet.database} follows each connection's safe mode instead; team floors only make it stricter. **Safety settings** goes to the [Safety](#safety) section.

## History

<DocsScreenshot name="settings-history" alt="Settings, History section: Query history: keep for, Query history: maximum entries, and Clear query history…" caption="Settings: History" light-only />

| Setting                            | What it does                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Query history: keep for**        | Days to keep query history, for every connection. Lowering it deletes older entries for good, at the next start or within a day. 0 keeps them forever. |
| **Query history: maximum entries** | Applies to every connection. Lowering it deletes the oldest entries for good, at the next start or within a day. 0 means no limit.                     |

**Clear query history…** deletes the query history of every connection. {applet.code} runs, Project timelines and recorded requests stay. It asks first, and it can't be undone. [History and saved queries](../database/history.md) explains the history.

## Servers

The SSH servers every applet can use: **New server**, and for each server **Test**, **Edit** and **Delete server…**. [Servers](./servers.md) explains them.

<DocsScreenshot name="settings-servers" alt="Settings, Servers section: New server, and the server shop-prod with its address, Production tag, Test, Edit and Remove, after a successful test" caption="Settings: Servers" />

## Accounts

Your sign-ins to GitHub and GitLab, which {applet.review} uses to read pull and merge requests and post your sign-offs under your own name: **Sign in to GitHub** and **Sign in to GitLab**, and for each account **Test** and **Sign out**. [Signing in to GitHub](../review/accounts.md) and [GitLab](../review/gitlab.md#sign-in) explain them.

<!-- screenshot: settings-accounts: Settings, Accounts section: Sign in to GitHub, and one github.com account signed in with a code, with Test and Sign out -->

## Import and export

<DocsScreenshot name="settings-transfer" alt="Settings, Import and export section: Tool paths, a list of tool names and paths with Add entry" caption="Settings: Import and export" light-only />

| Setting        | What it does                                                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tool paths** | Where to find the tools that backups and restores use, such as `pg_dump`, by tool name. **Add entry** adds one. The backup and restore dialogs fill this in when you choose **Set path…** for a tool {brand} can't find. Applies to this computer only. |

[Import, export and backup](../database/import-export-backup.md) explains when you need them.

## Snapshots

| Setting                                   | What it does                                                                                                                                                                     |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Space for snapshots (GiB)**             | What all [snapshots](../database/snapshots.md) may take together: 10 GiB by default, from 1 to 200. A snapshot that would pass it is refused, naming the largest ones to remove. |
| **Automatic snapshots kept per database** | How many of the snapshots taken after a branch site's seed or before a migration each database keeps: 3 by default, up to 20. A new one's plan removes the oldest past it.       |

## Query parameters

Which placeholders in a query are [parameters](../database/query-parameters.md): `:name` (and `@name` or `$name` where the database reads them), `$1`, `?`, and `${name}`. All four are on by default. Turn one off when your SQL uses it for something else.

## Query plans

How the [Plan tab](../database/query-plans.md) draws a query plan.

| Setting                  | What it does                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| **Plan layout**          | **Tree** or **Flame graph**.                                                                                     |
| **Plan bars by**         | What the bars measure: **Time** or **Cost**. Time needs **Run and time it (ANALYZE)**; without it, cost is used. |
| **Estimate miss factor** | Marks a step whose actual rows are off from the estimate by at least this factor.                                |

## Snippets

How many [snippets](../database/snippets.md) you have, and **Open the snippets panel** to change them.

## Drivers

The community drivers on this computer, and the ones the driver registry offers: install, update, roll back or uninstall them, **Install from file…**, **Check now**, and the registry's address. [Community drivers](../database/drivers.md) explains them, and what installing one means.

## Keyboard shortcuts

Every action in {brand} is a command, and every command can have a shortcut. This section lists them all, with their current keys. The [keyboard shortcuts page](../shortcuts.md) lists the defaults.

<DocsScreenshot name="settings-keymap" alt="Settings, Keyboard shortcuts section: a search field, Reset all shortcuts, and commands by category with their shortcuts and Change buttons" caption="Settings: Keyboard shortcuts" light-only />

- **Search by command or shortcut** filters the list.
- **Change** records a new shortcut: press the keys, or Escape to cancel.
- If the keys already belong to another command that can run at the same moment, {brand} says so. Choose **Use it for …** to move the shortcut, or **Keep it for …** to leave it where it was. A shortcut that commands of different applets share, or that {brand} gives to different commands for different times, such as <kbd>⌘.</kbd> for **Cancel deploy** and **Discard plan**, doesn't clash: the row says **They don't clash**. A shortcut you set yourself clashes with every command of the same applet, and every suite-wide one, that already has it.
- **Remove shortcut** removes a command's shortcut. **Reset** puts back its default.
- **Reset all shortcuts** puts every shortcut back to its default.

Shortcuts you've changed are marked **Custom**. They are saved with your settings, so **Export settings** takes them along.

## {applet.code} {#code}

<DocsScreenshot name="settings-code" alt="Settings, {applet.code} section: Run time limit (seconds), PHP binary, Slow query threshold (ms), Runs kept per scratchpad and Keep run values" caption="Settings: {applet.code}" light-only />

| Setting                       | What it does                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Run time limit (seconds)**  | Stops any run, of every scratchpad and on every target (this computer, a server, Docker or a site), once it takes longer than this. 30 seconds by default, from 1 to 3,600: 0 isn't allowed, so every run has a limit.                                                                                                                                                                           |
| **PHP binary**                | The `php` that runs scratchpads in a local folder. Leave it empty and {brand} finds one on your `PATH`, in Herd, Homebrew or `/usr/bin/php`. **Found PHP** lists the PHPs on this computer to pick from, Lerd's too, which runs code in its container: see [Which PHP runs](../code/targets.md#which-php-runs).                                                                                  |
| **Slow query threshold (ms)** | A query that takes at least this long is badged **slow** by [the query lens](../code/query-lens.md#badges-and-the-summary): in a run's **Queries** tab and its **Slow** filter, the run's summary line, a comparison of two runs, and a request's queries in {applet.sites}' request inspector. 100 ms by default, from 1 to 600,000 ms. A change re-marks open runs without running them again. |
| **Runs kept per scratchpad**  | How many runs each scratchpad's [history](../code/runs.md#history) keeps: 50 by default, up to 500, and 0 keeps none.                                                                                                                                                                                                                                                                            |
| **Keep run values**           | Whether stored runs keep their result, dumps, output, query values and exception messages: **Always**, **Outside protected environments** (the default) or **Never**. A change applies to runs from then on. See [What a stored run keeps](../code/runs.md#what-a-stored-run-keeps).                                                                                                             |

[Targets](../code/targets.md) explains where scratchpads run.

## {applet.sites} {#sites}

<!-- screenshot: settings-sites: Settings, {applet.sites} section: First preferred port, Stop sites when {brand} quits, Restart a process that crashes, Router port, Folder for branch checkouts, Container runtime, Simple mode and Suspend idle sites after (minutes) -->

| Setting                                | What it does                                                                                                                                                                                                                                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **First preferred port**               | Where the sites' [ports](../sites/running.md#ports) start: 8200 by default. Each process gets its preferred port once, from here up; a busy port moves to the next free one, up to 799 above it.                                                                                                   |
| **Stop sites when {brand} quits**      | On by default. Off, sites keep running after {brand} quits, and {brand} finds them again when it starts. See [When {brand} quits](../sites/running.md#quit).                                                                                                                                       |
| **Restart a process that crashes**     | On by default: after 1, 2, 4 and 8 seconds, until it has exited five times in two minutes. See [Crash restarts](../sites/running.md#crash-restarts).                                                                                                                                               |
| **Router port**                        | The port of {brand}'s router, where running sites answer at their [names](../sites/running.md#addresses), such as `http://shop.localhost:8180`: 8180 by default, from 80 to 65,535. A change restarts the router. [Ports 80 and 443](../sites/test-and-https.md#ports-80-and-443) sets it for you. |
| **HTTPS port**                         | The port running sites answer on at `https://<name>.test`, on this computer only: 8443 by default.                                                                                                                                                                                                 |
| **.test DNS port**                     | The loopback port {brand}'s resolver answers `.test` names on: 15353 by default.                                                                                                                                                                                                                   |
| **Folder for branch checkouts**        | Where Run branch puts each branch's checkout, in a `<project>.worktrees` folder. Empty, the default, puts it next to the Project's folder. It must be an existing folder outside the Project.                                                                                                      |
| **Container runtime**                  | What runs a site's [Compose services](../sites/services.md#compose-services): **Find one** (the default: Docker, else Podman), **Docker** or **Podman**.                                                                                                                                           |
| **Simple mode**                        | Off by default. On, each site shows one Start button, its address and the one thing to fix first. See [Simple mode](../sites/simple-mode.md#simple-mode).                                                                                                                                          |
| **Suspend idle sites after (minutes)** | 0 by default: never. Up to 1,440. See [Idle sites](../sites/simple-mode.md#idle-sites).                                                                                                                                                                                                            |

### Recorded requests

| Setting                                          | What it does                                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| **Keep requests for (hours)**                    | How long the [request inspector](../sites/requests.md) keeps a site's requests: 24 hours by default, from 1 to 168.      |
| **Space for each site's requests (MiB)**         | 256 MiB by default, from 16 to 4,096. Past it, a site's oldest requests go first; all sites together take at most 1 GiB. |
| **Body kept of each request and response (KiB)** | How much of each body the inspector keeps: 64 KiB by default, up to 1,024. 0 keeps none.                                 |

## {applet.review} {#review}

| Setting                                             | What it does                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Refresh pull requests every (minutes)**           | How often {applet.review} refreshes the list of pull requests while it's on screen, and checks the pull requests you tested for [notifications](../review/links.md#notifications): 5 minutes by default, up to 60. 0 refreshes only when you ask or come back to the window, and sends no notifications. |
| **Keep screenshots of closed pull requests (days)** | How long a closed or merged pull request's [screenshots](../review/evidence.md) stay on this computer: 90 days by default, from 7 to 365.                                                                                                                                                                |
| **Mode for new sessions**                           | Whose steps a new session keeps: **QA**, **Design** or **Product**, QA by default. You can pick another on the start card. See [Modes and roles](../review/modes.md).                                                                                                                                    |

**Review window hosts**, below, lists the hosts every [review window](../review/review-window.md#allow-a-host) of the repository you have open in {applet.review} may reach, each with **Remove**.

## {applet.deploy} {#deploy}

| Setting                      | What it does                                                                                                                                             |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Deploys kept per Project** | How many deploys this computer remembers for each Project: 200 by default, from 10 to 10,000. Older ones are removed. Each server keeps its own history. |

## Privacy and diagnostics

{brand} has no telemetry. It connects only to what you configured or explicitly started: your databases, your SSH hosts and Servers, the GitHub and GitLab [accounts](#accounts) you sign in to, the [AI providers](#ai) you add, the git repository [sync](#sync) uses, the [driver registry](#drivers) when you open **Drivers** or press **Check now**, and, if **Check for updates** is on, GitHub. **Network**, below, lists each host.

<DocsScreenshot name="settings-privacy" alt="Settings, Privacy and diagnostics section: the no-telemetry statement, Log level, the logs folder, Copy diagnostics and the secret storage in use" caption="Settings: Privacy and diagnostics" light-only />

| Setting or action    | What it does                                                                                                                                                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Log level**        | How much detail {brand} writes to the log files on this computer: **Errors only**, **Warnings and errors**, **Information** or **Debug (verbose)**. Secrets are never logged at any level. A change applies the next time {brand} starts. |
| **Open logs folder** | Shows the log files in your file manager. Logs stay on your computer.                                                                                                                                                                     |
| **Copy diagnostics** | Copies text for a bug report: versions, your operating system, the secret storage in use, and recent log lines. Passwords and other secrets are removed.                                                                                  |
| **Secret storage**   | Shows how saved passwords and keys are encrypted: the macOS keychain, Windows DPAPI, or your Linux keyring.                                                                                                                               |

If the Linux secret storage is weak or missing, this section says so and what to do. See [secret storage on Linux](../troubleshooting.md#secret-storage-on-linux).

## Sync

Keep connections, saved queries, snippets and settings the same on each of your computers, through a folder or a git repository you choose: what to sync, whether passwords sync (encrypted with a passphrase), the status with **Sync now**, and the changes waiting for you. [Sync](./sync.md) explains it all.

## Network

Every host {brand} has connected to, or tried to reach, grouped by applet. It's kept on your computer and never sent anywhere.

<DocsScreenshot name="settings-network" alt="Settings, Network section: Refresh, Export…, and tables of hosts by applet with their reason, what configured them, and when they were first seen and last used" caption="Settings: Network" light-only />

| Column                        | What it shows                                                                                                                                                                                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Host**                      | The host and port. Never a path, a user name or a password.                                                                                                                                                                                               |
| **Reason**                    | Why {brand} connected: a database, an SSH hop, a Server, a backup or restore tool, a code host's sign-in or API, fetching a branch, the update check, a tunnel, an AI provider, sync's git repository, the driver registry's list or a driver's download. |
| **Configured by**             | What asked for it: a connection, a Server, a GitHub or GitLab sign-in, an AI provider, sync, the driver registry, a site, a review window, a tunnel, the update check. A connection you've deleted says so.                                               |
| **First seen**, **Last used** | When {brand} first and last connected there.                                                                                                                                                                                                              |
| **Connections**, **Blocked**  | How many connections it made, and how many attempts it refused.                                                                                                                                                                                           |
| **Status**                    | **Allowed** while what configured the host still needs it; **Not allowed** once it's changed or deleted.                                                                                                                                                  |

{brand} blocks a connection to any host nothing you configured needs, and the error offers **Open Network ledger**. Change a connection's host, or delete the connection, and its old row stays but is no longer allowed.

- **Open** goes to what configured the row: the connection's settings, or **General** for the update check.
- **Refresh** reloads the list.
- **Export…** saves it as a JSON file, for an audit.

## AI

Off until you turn it on. **Use AI** asks you to read what is sent, and where, first. Then add your providers and their keys, opt in each connection AI may read, and set the token limits. [AI in the editor](./ai.md) explains each part.

## Agents

Lets coding agents on this computer use {brand} through MCP: the switch, the agents you set up and their setup snippets, which connections they may reach, the other things they may read, their limits, and what they did. [Coding agents (MCP)](./mcp.md) explains it all.
