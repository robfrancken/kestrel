# Running a site

A site runs as one or more processes on your computer, each a development server or worker the project already has (see [Processes](./adding.md#processes)). {applet.sites} starts them, gives them ports, keeps their logs, and restarts them when they crash.

The sidebar lists your sites, with a dot for each one's state: green for running, red for crashed, grey for stopped, amber in between. Click a site to show its page. Its header shows its name, its state, such as **Running**, and its address, with its PHP and Node.js, its kind, such as **Laravel**, and its environment. Its tabs are right under the header: **Overview**, with at most one notice when something needs you, **What's running** (its processes) and **What it uses** (its database and services); **Logs**; **Requests** (see [The request inspector](./requests.md)); **Services** (see [Services](./services.md)); **Recipe** (see [The recipe](./recipe.md)); and **Settings**. A branch site has **Snapshots** too. The line at the foot of the Overview gives its direct address and how many of its checks pass. <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd> hides and shows the sidebar.

<DocsScreenshot name="sites-running" alt="The page of shop: Running at http://shop.localhost:8180, with Stop and Open in browser, a notice about its APP_URL, what's running and what it uses" caption="A site’s page" light-only />

## Start, stop and restart

The site's header has one main button: **Start site** when it's stopped, **Open in browser** once it's running. **Stop** sits beside it while it runs, and **Restart** is in the **···** menu, with **Share…**, **Compare with the server…**, **Run a branch…**, **Tinker** and **Open the folder**. The keyboard works too, while {applet.sites} is on screen:

| Command                  | macOS          | Windows and Linux       |
| ------------------------ | -------------- | ----------------------- |
| **Start or stop site**   | <kbd>⌘↩</kbd>  | <kbd>Ctrl+Enter</kbd>   |
| **Restart site**         | <kbd>⌘R</kbd>  | <kbd>Ctrl+R</kbd>       |
| **Open site in browser** | <kbd>⌘O</kbd>  | <kbd>Ctrl+O</kbd>       |
| **Show site logs**       | <kbd>⇧⌘L</kbd> | <kbd>Ctrl+Shift+L</kbd> |

Point at a site in the sidebar for a quick **Start** or **Stop** button. **Open site folder in editor**, in the [command palette](../guide/command-palette.md), opens the site's folder with your [editor command](../guide/settings.md#opening-files-in-your-editor).

Starting a site starts the processes switched on in its [settings](./adding.md#site-settings). Under **What's running**, each process has its own **Start**, **Restart** and **Stop** (a running one's show when you point at its row), so you can run the queue worker only when you need it. **Start** and **Restart** are off, and say why, while the site has no PHP for a process that runs PHP, or while `vendor/` is missing for one that runs Composer's packages (`artisan` or a `vendor/bin/` program): the notice above has the fix. **Stop** stays on. Each row names the process, such as **The queue worker**, with its state, and under it its command, its port, how long it has been up, and how many times it has been restarted.

A site is **Stopped**, **Starting**, **Running**, **Stopping**, **Restarting**, **Crashed**, or **Partly running** when some of its processes run and others don't.

- **Before anything runs**, {brand} checks that each process has what it needs. If the site's PHP, Node.js or package manager can't be found, nothing starts, and {brand} says **The site couldn't start** and why.
- **A process with a port** is **Starting** until something answers on its port, then **Running**. If nothing answers within 30 seconds (60 for Vite and Node), it says **Started, but nothing answers on its port yet.** and keeps waiting.
- **Stopping** asks each process, and the programs it started, to stop, and ends them 3 seconds later if they haven't. On Windows they end at once.
- **Closing a window** leaves its sites running.

Starting a site follows the **Run code** rung of [the safety ladder](../guide/safety.md) for its environment. A site is always in a local, development or testing environment, where that rung is **Allow** out of the box, so it starts without asking.

## Ports

Each process that listens gets a **preferred port** when you add the site: the lowest port from **8200** up that no other site has. A Laravel site with Vite, for example, gets 8200 for `web` and 8201 for `vite`, and the next site 8202. The preferred port stays the same, so the site's address does too. Change it on the site's **Settings** tab, or change where numbering starts with **First preferred port** in [Settings](../guide/settings.md#sites).

When a site starts, {brand} checks the preferred port first. If something else is using it, the process takes the next free port, up to 799 above the first preferred port, and **What's running** shows the port it got. If no port is free, the process is **Crashed**, with **No free port was found from its preferred port up.**

Every process listens on `127.0.0.1` only, so only your computer can reach it, unless you [share](./sharing.md) the site.

## Addresses {#addresses}

A running site has two addresses: its name in the header, and its direct address in the line at the bottom of its page. Click one to copy it.

- **Its name**, through {brand}'s router: `http://shop.localhost:8180`, or for a branch site `http://feature.shop.localhost:8180`. Chrome, Edge, Firefox and `curl` find `*.localhost` names on their own, with no change to your computer. The router listens on your computer only, on the **Router port** in [Settings](../guide/settings.md#sites), 8180 out of the box, and passes each request to the site's own port.
- **Its direct address:** its `web` process's own port, or its `dev` process's for a Node site, such as `http://127.0.0.1:8200`.

With [.test names and HTTPS](./test-and-https.md), its name can be `https://shop.test` instead.

## Open the site

Click **Open in browser** in the site's header, or press <kbd>⌘O</kbd> / <kbd>Ctrl+O</kbd>, to open the site in your default browser, at its name. When this computer can't find `*.localhost` names itself (see the `.localhost` names check below), or the **Router port** is 80 without HTTPS, it opens the direct address instead.

## Checks

The **Checks** go through what the site needs, in order, each marked **OK**, **Warning** or **Problem**. The line at the bottom of the site's page counts them, such as **15 of 16 checks pass**: click it to see them all. The first one that isn't OK is the page's notice, with the one button that fixes it, where {brand} can:

| Check                  | What it looks at                                                                                                                                                                          | Its button                                                                                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **The folder**         | Whether it's still there. A site whose folder has gone can't start.                                                                                                                       | —                                                                                                                                                                        |
| **The folder's disk**  | Windows: a folder under `\\wsl$\` (or, inside WSL, under `/mnt/c/`) is slow to serve. It suggests the Linux file system or an antivirus exclusion, and changes nothing.                   | —                                                                                                                                                                        |
| **PHP** and **Node**   | Their version, against `composer.json`, `.nvmrc` or the [recipe](./recipe.md), such as **PHP 8.4.3 matches ^8.3**.                                                                        | **Get PHP 8.4.23** or **Get Node …**, when none on the computer suits (see [Managed runtimes](./php-and-node.md#managed-runtimes))                                       |
| **`vendor/`**          | Whether Composer's packages are installed.                                                                                                                                                | **Run composer install**                                                                                                                                                 |
| **`node_modules/`**    | The same, for a site that uses Node.                                                                                                                                                      | **Install packages**, with the lock file's own install                                                                                                                   |
| **`.env`**             | Laravel: whether it's there.                                                                                                                                                              | **Create .env and its key**, when there's a `.env.example`: it copies the file, then runs `php artisan key:generate` on that new file only. It never overwrites a `.env` |
| **`APP_KEY`**          | Laravel: whether it's set.                                                                                                                                                                | **Copy the command**: on a `.env` you already have, `php artisan key:generate` writes your file, so {brand} leaves it to you                                             |
| **`APP_URL`**          | Whether the links your app builds point at the running site. {brand} never changes `.env` for you.                                                                                        | —                                                                                                                                                                        |
| **Proxies**            | Laravel, over HTTPS or while shared: whether it trusts {brand}'s proxy (see [HTTPS links in Laravel](./sharing.md#https-links-in-laravel)).                                               | —                                                                                                                                                                        |
| **Each port**          | Whether it had to move.                                                                                                                                                                   | —                                                                                                                                                                        |
| **The router**         | Whether it listens on its port. If another program has it, choose another **Router port** in Settings.                                                                                    | —                                                                                                                                                                        |
| **`.localhost` names** | Whether this computer's own resolver finds `*.localhost` names. If not, Safari and command-line tools can't open them; Chrome, Edge and Firefox can, and the direct address always works. | —                                                                                                                                                                        |
| **The database**       | The one in `.env`, when it's on your computer: whether something answers on its port.                                                                                                     | —                                                                                                                                                                        |
| **Migrations**         | Laravel: how many migrations haven't run.                                                                                                                                                 | **Check migrations**, which runs `php artisan migrate:status`. That boots the app, so it runs only when you press it                                                     |
| **Processes**          | Whether every process switched on is running.                                                                                                                                             | —                                                                                                                                                                        |

**Run composer install**, **Install packages** and **Create .env and its key** follow the **Run code** rung of [the safety ladder](../guide/safety.md), which allows them on local. They run in the site's folder as tasks, which the **Logs** tab follows; the installs also run the scripts the project's `composer.json` or `package.json` names. **Check migrations** keeps only the count: the command's output is never shown or kept.

The checks update as the site starts and stops.

## Logs

The **Logs** tab shows what each process writes, its output and its errors together. Choose the process at the top.

<DocsScreenshot name="sites-logs" alt="shop’s Logs tab on its web process: the started line and six GET requests, with Follow, Copy, Delete log… and Reveal file" caption="A site’s Logs tab" light-only />

- **Follow** keeps the newest lines in view. Scroll up to read, and older lines load as you go; scroll back to the end and it follows again.
- **Wrap lines** wraps long lines inside the panel instead of scrolling sideways. {brand} remembers your choice.
- **Copy** copies the lines shown.
- **Delete log…** empties the process's log file on this computer and deletes its rotated copy, after asking. This can't be undone.
- **Reveal file** shows the log file in your file manager.

Besides the processes, the list at the top offers:

- **Laravel log**, for a Laravel site: the newest of `storage/logs/laravel.log` and its daily files, followed as the app writes it. {brand} only reads it, so it has no **Delete log…**.
- The tasks the checks run, such as **composer install**, a branch site's **Run log**, and a shared site's `share` log.

Each start adds a line such as `— started 14:03:11 · PHP 8.4.3 · port 8201 —`, so you can tell runs apart, and says when the preferred port was busy. Logs are kept on your computer, in {brand}'s data folder, never in the project: up to about 10 MB for each process, the oldest lines dropped first.

## Crash restarts

When a process stops without being asked to, {applet.sites} starts it again after 1 second, then 2, 4 and 8, and shows it as **Restarting**. A manual start resets the count.

If it exits five times within two minutes, {brand} stops restarting it: it's **Crashed**, with **Keeps crashing: restarts stopped after 5 exits in 2 minutes.** and its last lines shown under it, and a notification says which process keeps crashing. For a site in a Project environment, clicking it opens the site, where the **Logs** tab has the last lines. Fix the cause, then **Restart** it.

Turn **Restart after a crash** off in [Settings](../guide/settings.md#sites) to leave a crashed process stopped.

## Home and the command palette

[Home](../guide/home.md)'s {applet.sites} row says how the Project's site stands, such as **Running at shop.localhost:8180**. When it stopped unexpectedly, a notice at the top of Home says so, and **See what happened** opens its logs. Click the row to open {applet.sites}.

The [command palette](../guide/command-palette.md) has three verbs for the site of the environment chosen in the title bar:

- **start site** starts it and shows it;
- **open site** opens it in your browser, from any applet;
- **run branch** _name_ opens [Run branch](./branches.md) for that branch, and runs nothing until you press **Run branch**.

While {applet.sites} is on screen, it also has **Open the site's database** (in {applet.database}: the environment's connection, or a branch site's own database), **Tinker in the site** (a scratchpad in {applet.code} that runs in the site's folder, with its PHP) and **Show the branch site's runs on the timeline**.

## When {brand} quits {#quit}

Out of the box, quitting {brand} stops every site it started.

Turn **Stop sites when {brand} quits** off in [Settings](../guide/settings.md#sites) to leave them running. The next time {brand} starts, it finds them again and shows them as running, with `— still running from the last session —` in their logs. {brand} only ever stops a process it recognises as the one it started, so a program that has since taken its place is left alone.
