# Running a site

A site runs as one or more processes on your computer, each a development server or worker the project already has (see [Processes](./adding.md#processes)). {applet.sites} starts them, gives them ports, keeps their logs, and restarts them when they crash.

The sidebar lists your sites, with a dot for each one's state: green for running, red for crashed, grey for stopped, amber in between. Click a site to show it, with three tabs: **Overview**, **Logs** and **Settings**. <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd> hides and shows the sidebar.

<!-- screenshot: sites-running: a running Laravel site's header with its URL, PHP version and kind, Open in browser, Restart and Stop, and the Overview tab -->

## Start, stop and restart

The site's header has one main button: **Start site** when it's stopped, **Open in browser** once it's running. **Restart** and **Stop** sit beside it while it runs. The keyboard works too, while {applet.sites} is on screen:

| Command                  | macOS          | Windows and Linux       |
| ------------------------ | -------------- | ----------------------- |
| **Start or stop site**   | <kbd>⌘↩</kbd>  | <kbd>Ctrl+Enter</kbd>   |
| **Restart site**         | <kbd>⌘R</kbd>  | <kbd>Ctrl+R</kbd>       |
| **Open site in browser** | <kbd>⌘O</kbd>  | <kbd>Ctrl+O</kbd>       |
| **Show site logs**       | <kbd>⇧⌘L</kbd> | <kbd>Ctrl+Shift+L</kbd> |

Point at a site in the sidebar for a quick **Start** or **Stop** button. **Open site folder in editor**, in the [command palette](../guide/command-palette.md), opens the site's folder with your [editor command](../guide/settings.md#opening-files-in-your-editor).

Starting a site starts the processes switched on in its [settings](./adding.md#site-settings). On the **Overview** tab, under **Processes**, each process has its own **Start**, **Restart** and **Stop**, so you can run the queue worker only when you need it. Each row shows the process's state, its command, its port, how long it has been up, and how many times it has been restarted.

A site is **Stopped**, **Starting**, **Running**, **Stopping**, **Restarting**, **Crashed**, or **Partly running** when some of its processes run and others don't.

- **Before anything runs**, {brand} checks that each process has what it needs. If the site's PHP, Node.js or package manager can't be found, nothing starts, and {brand} says **The site couldn't start** and why.
- **A process with a port** is **Starting** until something answers on its port, then **Running**. If nothing answers within 30 seconds (60 for Vite and Node), it says **Started, but nothing answers on its port yet.** and keeps waiting.
- **Stopping** asks each process, and the programs it started, to stop, and ends them 3 seconds later if they haven't. On Windows they end at once.
- **Closing a window** leaves its sites running.

Starting a site follows the **Run code** rung of [the safety ladder](../guide/safety.md) for its environment. A site is always in a local, development or testing environment, where that rung is **Allow** out of the box, so it starts without asking.

## Ports

Each process that listens gets a **preferred port** when you add the site: the lowest port from **8200** up that no other site has. A Laravel site with Vite, for example, gets 8200 for `web` and 8201 for `vite`, and the next site 8202. The preferred port stays the same, so the site's address does too. Change it on the site's **Settings** tab, or change where numbering starts with **First preferred port** in [Settings](../guide/settings.md#sites).

When a site starts, {brand} checks the preferred port first. If something else is using it, the process takes the next free port, up to 799 above the first preferred port, and the **Overview** shows the port it got. If no port is free, the process is **Crashed**, with **No free port was found from its preferred port up.**

Every process listens on `127.0.0.1` only, so only your computer can reach it.

## Open the site

Click **Open in browser** in the site's header, or press <kbd>⌘O</kbd> / <kbd>Ctrl+O</kbd>, to open the site in your default browser. The address is that of its `web` process, or its `dev` process for a Node site, such as `http://127.0.0.1:8200`. It's shown in the header once the site is running: click it to copy it.

## Checks

The **Overview** tab's **Checks** list what {brand} sees in the folder, each marked **OK**, **Warning** or **Problem**:

- **The folder**, and whether it's still there. A site whose folder has gone can't start.
- **PHP**, for a Laravel or PHP site: its version, and whether it matches `composer.json`, such as **PHP 8.4.3 matches ^8.3**.
- **Node**, for a site that runs Node: the same, against `.nvmrc`, `.node-version` or `engines.node`.
- **`vendor/`** and **`node_modules/`**: whether the packages are installed. When they aren't, install them in the folder yourself, such as with `composer install`.
- **`.env`**, for a Laravel site: whether it's there. If not, copy `.env.example` to `.env`.
- **`APP_URL`**: whether the links your app builds point at the running site. {brand} never changes `.env` for you.
- **The database** in `.env`, when it's on your computer: whether something answers on its port.
- **Each port**, and whether it had to move.

The checks update as the site starts and stops.

## Logs

The **Logs** tab shows what each process writes, its output and its errors together. Choose the process at the top.

<!-- screenshot: sites-logs: the Logs tab of a Laravel site, showing the web process's requests, with Follow, Copy, Clear and Reveal file -->

- **Follow** keeps the newest lines in view. Scroll up to read, and older lines load as you go; scroll back to the end and it follows again.
- **Copy** copies the lines shown.
- **Clear** empties the process's log, straight away.
- **Reveal file** shows the log file in your file manager.

Each start adds a line such as `— started 14:03:11 · PHP 8.4.3 · port 8201 —`, so you can tell runs apart, and says when the preferred port was busy. Logs are kept on your computer, in {brand}'s data folder, never in the project: up to about 10 MB for each process, the oldest lines dropped first.

## Crash restarts

When a process stops without being asked to, {applet.sites} starts it again after 1 second, then 2, 4 and 8, and shows it as **Restarting**. A manual start resets the count.

If it exits five times within two minutes, {brand} stops restarting it: it's **Crashed**, with **Keeps crashing: restarts stopped after 5 exits in 2 minutes.** and its last lines shown under it, and a notification says which process keeps crashing. Fix the cause, then **Restart** it.

Turn **Restart a process that crashes** off in [Settings](../guide/settings.md#sites) to leave a crashed process stopped.

## When {brand} quits {#quit}

Out of the box, quitting {brand} stops every site it started.

Turn **Stop sites when {brand} quits** off in [Settings](../guide/settings.md#sites) to leave them running. The next time {brand} starts, it finds them again and shows them as running, with `— still running from the last session —` in their logs. {brand} only ever stops a process it recognises as the one it started, so a program that has since taken its place is left alone.
