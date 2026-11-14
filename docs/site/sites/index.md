# {applet.sites}

{applet.sites} ({applet.sites.descriptor}) is the {brand} applet for running a project's site on your computer. Add a folder, and {applet.sites} works out how to serve it: `php artisan serve` and Vite for a Laravel app, PHP's built-in server for plain PHP, or the `dev` script of a Node app. Start it, open it at a name such as `http://shop.localhost:8180`, and read its logs, with crashed processes restarted for you. When you want more, {applet.sites} runs its databases and mail catcher, downloads a PHP or Node.js, serves it over HTTPS at `shop.test`, and shares it with a phone or a colleague. Every feature is free.

Open it from the sidebar on the left of the window, or with <kbd>⌥⌘3</kbd> / <kbd>Ctrl+Alt+3</kbd>. It works best with a [Project](../guide/projects.md) open: a site added from the Project's folder belongs to the Project, and the list shows the open Project's sites only (with **No Project**, the sites in none).

<DocsScreenshot name="sites-overview" alt="shop, a running Laravel site, on its page: running at its URL, one notice, what's running and what it uses" caption="A site’s page" />

## Adding a site

- [Add a site](./adding.md#add-a-site) from the sidebar, the empty page or <kbd>⌘N</kbd> / <kbd>Ctrl+N</kbd>.
- [How detection works](./adding.md#how-detection-works): {brand} reads the folder's files, and runs nothing, to tell a Laravel app, plain PHP and a Node app apart.
- [Processes](./adding.md#processes): the development servers each kind of site runs, and which start with it.
- [Sites and Projects](./adding.md#sites-and-projects): which environment a site belongs to.
- [Site settings](./adding.md#site-settings): rename a site, choose its PHP, switch processes on and off, change their ports, or remove it.
- [The recipe](./recipe.md): the processes, runtimes, services and branch setup a team shares in the project file, and the [Run a program?](./recipe.md#run-a-program) approval before its commands run.

## Running a site

- [Start, stop and restart](./running.md#start-stop-and-restart) a site, or one of its processes.
- [Ports](./running.md#ports): each process keeps a port from 8200 up, and moves to the next free one when it's busy.
- [Addresses](./running.md#addresses): `http://shop.localhost:8180` through {brand}'s router, and the direct `http://127.0.0.1:8200`; [open the site](./running.md#open-the-site) in your browser.
- [Checks](./running.md#checks): what the site needs, in order, with one button for the first thing to fix.
- [Logs](./running.md#logs) of each process and the Laravel log, kept on your computer.
- [Home and the command palette](./running.md#home-and-the-command-palette): the site on Home, and **start site**, **open site** and **run branch**.
- [Crash restarts](./running.md#crash-restarts), and when they stop.
- [When {brand} quits](./running.md#quit): stop the sites, or leave them running.

## PHP and Node

- [Which PHP runs](./php-and-node.md#which-php-runs): the newest one that matches `composer.json`, or one you choose.
- [Choose a PHP binary](./php-and-node.md#choose-a-php-binary), and [Run a program?](./php-and-node.md#run-a-program), the approval for a PHP {brand} didn't find itself.
- [Which Node runs](./php-and-node.md#which-node-runs), and which package manager.
- [Managed runtimes](./php-and-node.md#managed-runtimes): a PHP or Node.js {brand} downloads and checks, when none on the computer suits.

## Services

- [Compose services](./services.md#compose-services): the project's Docker Compose file, Laravel Sail's too, with ports kept on your computer, or [services {brand} adds](./services.md#add-services) for a project without one.
- [Native services](./services.md#native-services): MySQL, MariaDB, PostgreSQL, Redis and Mailpit with no container, and what [no passwords](./services.md#no-passwords) means.

## Names, HTTPS and sharing

- [.test names and HTTPS](./test-and-https.md): `shop.test`, a local certificate authority, and ports 80 and 443, each previewed, asked for, and undone with [Undo everything](./test-and-https.md#undo-everything) before you uninstall {brand}.
- [Sharing a site](./sharing.md) on your network, or through Cloudflare, ngrok or Expose, for a set time, with a share key.
- [Compare with the server](./parity.md): `.env` key names, PHP and its extensions, against the environment's server.

## For everyone on the team

- [Run branch](./branches.md): another branch beside the main site, in its own worktree with its own `.env` and database; [update it](./branches.md#update-a-branch-site), [reset its database](./branches.md#reset) or [remove it](./branches.md#remove), and [restore one of its snapshots](./snapshots.md).
- [Simple mode](./simple-mode.md#simple-mode): one Start button that installs what the site needs first.
- [Idle sites](./simple-mode.md#idle-sites) stop by themselves, and start again on the next visit.
- [Worktrees you made yourself](./simple-mode.md#worktrees) run as branch sites, which {brand} never removes.

## The request inspector

- [What is recorded](./requests.md#what-is-recorded): every request through the router, and for a Laravel site, after one press, its queries, logs, exceptions, mail and queued jobs.
- [Reading a request](./requests.md#reading-a-request), its queries and their origins, and [explaining a captured query](./requests.md#explain) in {applet.database}.
- [Redaction](./requests.md#redaction) and [how long requests are kept](./requests.md#how-long-requests-are-kept).
- [Shares](./requests.md#shares): visitors are recorded only with **Record visitors**.

## Limits

- **Laravel, plain PHP and Node.** A folder {brand} can't place is added, but has nothing to run.
- **Your computer first.** Every site listens on `127.0.0.1`. Other devices reach it only while you [share](./sharing.md) it.
- **Kept on this computer.** Sites themselves aren't saved in the [project file](../guide/projects.md#the-project-file): each person adds their own. The [recipe](./recipe.md) is what a team shares.
- Each page names its own limits, such as which [native services](./services.md#limits) have a build for your computer.

## Settings

- **Settings → {applet.sites}** holds the first preferred port, whether sites stop when {brand} quits, whether crashed processes restart, the router's port, the folder for branch checkouts, the container runtime, simple mode and idle sites. See [Settings](../guide/settings.md#sites).
