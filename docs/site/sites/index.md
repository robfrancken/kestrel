# {applet.sites}

{applet.sites} ({applet.sites.descriptor}) is the {brand} applet for running a project's site on your computer. Add a folder, and {applet.sites} works out how to serve it: `php artisan serve` and Vite for a Laravel app, PHP's built-in server for plain PHP, or the `dev` script of a Node app. Start it, open it in your browser, and read its logs, with crashed processes restarted for you. Every feature is free.

Open it from the applet rail on the left of the window, or with <kbd>⌥⌘3</kbd> / <kbd>Ctrl+Alt+3</kbd>. It works best with a [Project](../guide/projects.md) open: a site added from the Project's folder belongs to the Project, and comes first in the list.

<!-- screenshot: sites-overview: a running Laravel site on its Overview tab, with its web and vite processes and its checks -->

## Adding a site

- [Add a site](./adding.md#add-a-site) from the sidebar, the empty page or <kbd>⌘N</kbd> / <kbd>Ctrl+N</kbd>.
- [How detection works](./adding.md#how-detection-works): {brand} reads the folder's files, and runs nothing, to tell a Laravel app, plain PHP and a Node app apart.
- [Processes](./adding.md#processes): the development servers each kind of site runs, and which start with it.
- [Sites and Projects](./adding.md#sites-and-projects): which environment a site belongs to.
- [Site settings](./adding.md#site-settings): rename a site, choose its PHP, switch processes on and off, change their ports, or remove it.

## Running a site

- [Start, stop and restart](./running.md#start-stop-and-restart) a site, or one of its processes.
- [Ports](./running.md#ports): each process keeps a port from 8200 up, and moves to the next free one when it's busy.
- [Open the site](./running.md#open-the-site) in your browser.
- [Checks](./running.md#checks): whether the folder, PHP, Node, `vendor/`, `.env` and the database look right.
- [Logs](./running.md#logs) of each process, kept on your computer.
- [Crash restarts](./running.md#crash-restarts), and when they stop.
- [When {brand} quits](./running.md#quit): stop the sites, or leave them running.

## PHP and Node

- [Which PHP runs](./php-and-node.md#which-php-runs): the newest one that matches `composer.json`, or one you choose.
- [Choose a PHP binary](./php-and-node.md#choose-a-php-binary), and [Run a program?](./php-and-node.md#run-a-program), the approval for a PHP {brand} didn't find itself.
- [Which Node runs](./php-and-node.md#which-node-runs), and which package manager.

## The request inspector

- [What is recorded](./requests.md#what-is-recorded): every request through the router, and for a Laravel site, after one press, its queries, logs, exceptions, mail and queued jobs.
- [Reading a request](./requests.md#reading-a-request), its queries and their origins, and [explaining a captured query](./requests.md#explain) in {applet.database}.
- [Redaction](./requests.md#redaction) and [how long requests are kept](./requests.md#how-long-requests-are-kept).
- [Shares](./requests.md#shares): visitors are recorded only with **Record visitors**.

## Limits

{applet.sites} is new, and does less than it will:

- **Your computer only.** Every site listens on `127.0.0.1`, at an address such as `http://127.0.0.1:8200`. Other devices on your network can't reach it, and there are no `.test` names or HTTPS yet.
- **Laravel, plain PHP and Node.** A folder {brand} can't place is added, but has nothing to run.
- **Detected processes only.** You can switch them on and off and change their ports, but not their commands.
- **Your own databases.** A site uses the database its `.env` names; {applet.sites} doesn't start one.
- **Kept on this computer.** Sites aren't saved in the [project file](../guide/projects.md#the-project-file): each person adds their own.

## Settings

- **Settings → {applet.sites}** holds the first preferred port, whether sites stop when {brand} quits, and whether crashed processes restart. See [Settings](../guide/settings.md#sites).
