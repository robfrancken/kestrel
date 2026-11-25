# Adding a site

A site is a folder on your computer that {applet.sites} knows how to serve, with the development servers it runs: its **processes**. Adding one runs nothing: {brand} reads the folder, shows what it found, and starts the site only when you ask.

## Add a site

1. Click **Add a site** at the bottom of the sidebar or on the empty page, or press <kbd>⌘N</kbd> / <kbd>Ctrl+N</kbd> (**Add a site…** in the command palette).
2. Click **Choose folder…** and choose the folder the site lives in. When the Project you're in has no site yet, the dialog starts on the Project's folder, and the empty page offers a button for it, such as **Add shop as a site**.
3. {brand} looks at the folder and says what it found, such as **{brand} found: Laravel · serves public · PHP ^8.3 · npm**. See [How detection works](#how-detection-works).
4. Check the **Name**. It starts as the folder's name.
5. For a Laravel or PHP site, choose its **PHP**: **Automatic**, or one {brand} found. See [Which PHP runs](./php-and-node.md#which-php-runs).
6. Under **Processes**, switch on the ones that should start with the site. Each shows the command it runs.
7. Click **Add site**, or **Add and start** to start it straight away.

<DocsScreenshot name="sites-add" alt="The Add a site dialog for the Laravel folder /Users/dev/Code/shop: what was found, the name shop, PHP Automatic, and the web, vite and queue processes" caption="Add a site" light-only />

A folder can be one site only: adding it again says **A site already serves** and the folder. If {brand} can't tell how to serve the folder, it says **{brand} can't tell how to serve this folder yet.** You can still add it, but it has nothing to run.

## How detection works

{brand} only reads the folder's files. It never runs the project's code, and it never writes to the folder.

| Kind        | When                                                                                                    | Serves                                       |
| ----------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **Laravel** | The folder has an `artisan` file, and `composer.json` requires `laravel/framework`                      | `public`                                     |
| **PHP**     | Not Laravel, and the folder has a `composer.json`, a `.php` file, `public/index.php` or `web/index.php` | `public`, else `web`, else the folder itself |
| **Node**    | No `composer.json`, and `package.json` has a `dev` script, or else a `start` script                     | Whatever the script serves                   |
| **Unknown** | Anything else                                                                                           | Nothing                                      |

It also reads:

- the PHP version the project asks for, from `require.php` in `composer.json`;
- the Node.js version, from `.nvmrc`, `.node-version` or `engines.node` in `package.json`, in that order;
- the package manager, from the lock file: pnpm, Yarn, Bun or npm;
- whether the `dev` script runs Vite;
- whether `vendor/`, `node_modules/` and `.env` are there;
- from `.env`, only `APP_URL`, `QUEUE_CONNECTION` and the database's driver, host and port. Never a user name or a password.

{brand} looks again each time you open the dialog or choose a folder, and each time it shows the site, so the site follows changes to the folder.

## Processes

Each kind of site runs these processes. `{port}` is the process's [port](./running.md#ports), filled in when it starts; `{pm}` is the project's package manager.

| Kind    | Process    | Command                                                        | Starts with the site                                                    |
| ------- | ---------- | -------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Laravel | `web`      | `php artisan serve --host=127.0.0.1 --port={port}`             | Yes                                                                     |
| Laravel | `vite`     | `{pm} run dev`, on `127.0.0.1` and its own port                | Yes, when the project uses Vite                                         |
| Laravel | `queue`    | `php artisan queue:listen --tries=1`                           | When `QUEUE_CONNECTION` in `.env` is set to something other than `sync` |
| Laravel | `schedule` | `php artisan schedule:work`                                    | No                                                                      |
| PHP     | `web`      | `php -S 127.0.0.1:{port}`, serving the folder it found         | Yes                                                                     |
| Node    | `dev`      | `{pm} run dev` (or `start`), with `PORT` and `HOST` set for it | Yes                                                                     |

`php` is the site's [PHP](./php-and-node.md#which-php-runs). Every process runs in the site's folder, on your computer, and listens on `127.0.0.1` only.

A project's [recipe](./recipe.md) can change these processes and add its own, for everyone who works on it, and you can add [your own](./recipe.md#your-own-processes) in the site's **Settings** tab.

## Sites and Projects

A site added from the folder of the Project you're in belongs to that Project: the sidebar lists it while that Project is open, and the [Projects overview](../guide/projects.md#links) shows it on the Project's environment. A site from any other folder belongs to no Project, and the sidebar lists it under **No Project**.

A site belongs to one environment, tagged **local**, **development** or **testing**: a site is your own copy, never staging or production. {applet.sites} picks the environment chosen in the title bar when it has one of those tags, else the Project's first local one, else its first development or testing one. Change it on the site's **Settings** tab.

Sites are kept on your computer, not in the [project file](../guide/projects.md#the-project-file): each person adds their own.

## Site settings

The **Settings** tab of a site changes it. Each change applies as you make it.

<DocsScreenshot name="sites-settings" alt="shop’s Settings tab: Name, Environment, PHP with Automatic (PHP 8.4.23), its processes with their switches and preferred ports, and Remove site…" caption="A site’s Settings tab" light-only />

- **Name**. It also sets the site's address, such as `shop.localhost:8180`.
- **Environment**, for a site in a Project: one of its local, development or testing environments.
- **PHP**, for a Laravel or PHP site: **Automatic**, one {brand} found, or **Choose a PHP binary…**. See [Choose a PHP binary](./php-and-node.md#choose-a-php-binary). **Get PHP…** opens [Runtimes](./php-and-node.md#managed-runtimes).
- **Processes**: for each, **Start** _process_ **with the site**, and its **Preferred port**, a whole number from 1024 to 65,535. Switching a running process off doesn't stop it; it just won't start next time. **Add a process** adds [one of your own](./recipe.md#your-own-processes).
- **Remove site…** stops the site and forgets it, after asking. Its folder, its files and its database are left as they are; its [logs](./running.md#logs) go with it.
