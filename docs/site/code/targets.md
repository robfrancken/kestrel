# Targets

A scratchpad's target is where it runs: in one of the Project's environments, which each run code in their own place, in a folder on this computer, or in no folder at all.

## Where it runs

Under the scratchpad's name, **Runs in** says where **Run** will run the code: a pill with the Project's name, then the environment, "Laravel" for a Laravel app, and how that environment runs code, such as "shop Local · Laravel · Docker". A screen reader reads the whole sentence, such as "Runs in Docker (laravel.test), in Local for shop." Click the pill to choose somewhere else. The dialog, **Where should** and the scratchpad's name, offers one card for each place, with one sentence about it:

- **Plain PHP on this computer** runs the code as plain PHP, with this computer's PHP, in a folder of {brand}'s own.
- **The Project's environments**, each with where it runs code, and an **Asks before changes** badge for a [protected one](#protected-environments).
- **A folder on this computer** asks for a folder when you choose it (see [A local folder](#a-local-folder)).

Pick one and click **Choose**; **Cancel** keeps the place you had. **Set up where … runs…**, at the bottom left, changes where the current environment runs code (see [Configure a target](#configure-a-target)).

<DocsScreenshot name="code-target-place" alt="The Where should users run? dialog for the shop Project: Plain PHP on this computer; shop Local, in Docker, in the laravel.test container, chosen; shop Staging, on this computer, in the project folder, changes to data ask first; shop Production, on shop-prod over SSH, changes to data ask first; A folder on this computer; then Set up where Local runs…, Cancel and Choose" caption="Where the scratchpad runs" />

A scratchpad of the Project you're in starts on the environment chosen in the title bar; change the environment there and the scratchpad follows, until you choose a place with the **Runs in** pill. A scratchpad of another Project starts on the environment it was created in, and a global one on plain PHP. What you choose holds for that tab.

When the environment can't run code as it's set up, a notice under the scratchpad's name says why, such as "Link a Server to this environment to run on it.", with **Change**.

## Kinds of target

Each environment of a Project runs code in one of three ways:

| Runs                               | Where the code runs                                                                                                           | What it needs                                                                                   |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **Locally, in the Project folder** | This computer's PHP, in the Project folder                                                                                    | PHP 8.1 or later (see [Which PHP runs](#which-php-runs))                                        |
| **In a Docker Compose service**    | `php` in a running service of the Project's Compose file, such as Laravel Sail's `laravel.test`, in a folder of the container | Docker running, and the service started                                                         |
| **On the linked Server, over SSH** | `php` on the Server linked to the environment, in a folder on the Server                                                      | Exactly one [Server](../guide/servers.md) linked to the environment, and PHP 8.1 or later on it |

An environment that hasn't been set up runs locally, in the Project folder.

## Configure a target

Choose **Set up where … runs…** in the **Runs in** dialog, or run **Configure target…** from the [command palette](../guide/command-palette.md), to change where the scratchpad's environment runs code. The dialog, **Target for** and the environment's name, asks:

- **Runs**: **Locally, in the Project folder**, **In a Docker Compose service** or **On the linked Server, over SSH**. An environment whose code runs in its local site shows **In the environment’s local site ({applet.sites})**: the site's folder and PHP. Choosing another and saving replaces it for everyone on the Project; saving without choosing another keeps it.
- For Docker: the **Service** (a list of the Compose file's services, when {brand} can read it), the **Folder in the container** where the app is, such as `/var/www/html`, and the **Compose file (optional)**, when it isn't the folder's default one.
- For a Server: the **Folder on the Server** where the app is, such as `/var/www/shop/current`. The Server and how to reach it come from the environment's [link to a Server](../guide/servers.md#link-a-server-to-a-project).

Folders must be absolute paths. **Save** applies the change to every scratchpad in that environment.

<DocsScreenshot name="code-target-dialog" alt="The Target for Local dialog: Runs set to In a Docker Compose service, Service laravel.test, Folder in the container /var/www/html, and an empty Compose file field" caption="Configure target…: Target for Local" light-only />

Targets are kept in the Project's [project file](../guide/projects.md#the-project-file), under `code`, so everyone on the Project shares them once you commit it. They hold no passwords or keys:

```json
"code": {
  "environments": {
    "local": { "target": "docker", "service": "laravel.test", "path": "/var/www/html" },
    "production": { "target": "server", "path": "/var/www/shop/current" }
  }
}
```

A Project without a project file can't keep targets yet: the dialog says so and offers **Save project file** to write one first. If the project file has an error, fix it, then configure the target.

## A local folder

**A folder on this computer**, in the **Runs in** dialog, runs the scratchpad in a folder on this computer, with this computer's PHP. Use it for a global scratchpad, or for code that isn't a Project. The **Runs in** pill names the folder. A Laravel app in the folder boots as it does for a Project; any other folder runs as plain PHP.

A run in a local folder never asks first: it isn't in a Project's environment.

## Protected environments

Running code in an environment follows that environment's rung for **Run code** on [the safety ladder](../guide/safety.md). Out of the box, local environments run without asking, and staging and production ask first. Change the rungs in **Settings → Protected environments**; a team can also set a minimum for its Project in the project file.

When a run asks first, a confirmation in the environment's colour names the environment and where the code will run. **Run** starts it; **Cancel** leaves everything as it was, and {applet.code} says "The run was cancelled". The confirmation and your answer go on the Project's [timeline](../guide/projects.md#the-project-timeline).

Which confirmation a run gets also depends on its [run level](./query-lens.md#run-levels): Read-only and Dry run are **Run code**, and Write and Apply are **Write**. Production starts at **Read-only**, so its database refuses writes unless you choose another level; a Write there needs a [dry run](./query-lens.md#dry-run-and-the-writes-tab) first, then **Apply**. See [What asks first](./query-lens.md#what-asks-first).

## Which PHP runs

- **Locally**, {applet.code} uses the PHP set in **PHP binary**, in **Settings → {applet.code}**. Leave it empty to find one on your `PATH`, in Laravel Herd, in Homebrew, or at `/usr/bin/php`. See [Settings](../guide/settings.md).
- **Through Lerd**, when **PHP binary** is Lerd's `php`: pick it from **Found PHP**, beside the field. Lerd runs your code with its PHP, in its container, in the same folder as on this computer. Its container reaches only the folders Lerd shares with it, such as your home folder. Anywhere else, the run stops and says **Lerd’s PHP can’t reach this folder**, with the folder.
- **In Docker or on a Server**, it runs the `php` found in the container or on the Server.

**Found PHP** lists every PHP on this computer, with its version. It also lists Laravel Sail's and other containers' `php`, greyed out: code can't run through them here. To run code in a Sail container, use **In a Docker Compose service**.

Every target needs PHP 8.1 or later. Point at the status line to see the version each run used.
