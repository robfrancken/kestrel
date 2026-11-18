# The recipe

The recipe says how a Project is deployed: where the server fetches the code, what it builds, which migrations it runs, and where each environment lives on its server. It's kept in the Project's [project file](../guide/projects.md#the-project-file), `.<command>/project.json`, under `deploy`, so the whole team deploys the same way once it's committed. It holds no passwords or server details: each person links their own [Server](./targets.md#link-a-server).

{brand} reads the recipe from your copy of the Project's folder.

## Zero downtime or a script

A recipe uses one of two strategies:

- **Zero downtime** (`"strategy": "releases"`, the default): each deploy fetches the commit into a new release folder and builds it there, while the live site carries on. Going live switches the `current` link to the new folder in one step. The last releases stay on the server, for [rollback](./releases.md).
- **Script** (`"strategy": "script"`): your own steps run in place, in the environment's folder, such as `git pull` and `composer install`. There are no releases and no rollback. Use it for a server you already deploy to by hand.

A zero-downtime deploy lays out the environment's folder like this:

```
/var/www/shop
├── .<command>/
├── current -> releases/20261021-140311-a1b2c3d
├── releases/
│   ├── 20261020-091502-9f8e7d6
│   └── 20261021-140311-a1b2c3d
└── shared/
    ├── .env
    └── storage/
```

`.<command>/` holds {brand}'s own files: the lock, each deploy's log, the releases' details, the server's copy of the repository and the team's history.

Point your web server at `current/public` (for Laravel).

## The Recipe tab

The **Recipe** tab edits the recipe in a form. When the Project has no recipe yet, click **Create recipe**: the form starts from what {brand} detected in the folder, such as Laravel's build, migration and cache commands, and a path such as `/var/www/shop` for each environment. Nothing is written until you save.

<DocsScreenshot name="deploy-recipe" alt="The Recipe tab of shop with Zero downtime chosen, the repository git@github.com:example/shop.git, PHP version 8.3, the shared paths, the build lines, migrations, the health check, and each environment’s path" caption="The Recipe tab" light-only />

Change what you need, then click **Save to project file**. It writes the project file's `deploy` key and leaves the rest of the file as it was; it never commits. Commit it to share it: each machine then has to allow the changed recipe again. **Discard changes** goes back to what's saved. A Project without a project file asks to write one first, with its environments: **Write and save**.

You can also edit the project file yourself: {brand} notices the change.

## Zero downtime

```json
"deploy": {
  "recipe": {
    "strategy": "releases",
    "repository": "git@github.com:acme/shop.git",
    "php": "8.3",
    "keepReleases": 5,
    "shared": [".env", "storage"],
    "build": [
      "composer install --no-dev --prefer-dist --no-interaction --optimize-autoloader",
      "npm ci && npm run build"
    ],
    "migrate": { "run": "php artisan migrate --force", "preview": "laravel" },
    "beforeSwitch": ["php artisan optimize"],
    "afterSwitch": ["php artisan queue:restart"],
    "healthCheck": { "url": "https://shop.example.com/up", "expectStatus": 200, "timeoutSeconds": 30 },
    "timeoutMinutes": 30
  },
  "environments": {
    "staging": { "path": "/var/www/shop-staging", "branch": "develop" },
    "production": { "path": "/var/www/shop", "branch": "main" }
  }
}
```

| Key                         | In the form                     | What it does                                                                                                                                                                                                                                                                                       |
| --------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repository`                | **Repository**                  | Where the server fetches the code: `user@host:path`, `ssh://…`, `https://…` without a password, or a path on the server. Left out, it's the Project's Git remote.                                                                                                                                  |
| `source`                    | **Code comes from**             | `fetch`, the default: the server fetches the commit from the repository. `upload`: your computer [uploads it](./upload.md). Uploading needs the zero-downtime strategy.                                                                                                                            |
| `php`                       | **PHP version**                 | Such as `8.3`: the server's `php8.3` runs as `php` in every command. Left out, the server's own `php` runs.                                                                                                                                                                                        |
| `keepReleases`              | **Releases kept on the server** | How many releases stay on the server, from 2 to 50: 5 by default. The live one and the one before it are always kept.                                                                                                                                                                              |
| `shared`                    | **Shared paths**                | Files and folders that live in `shared/` and are linked into every release, so they outlast it: `.env` and `storage` by default.                                                                                                                                                                   |
| `build`                     | **Build**                       | Commands that build the release, in its folder, before anything goes live.                                                                                                                                                                                                                         |
| `migrate`                   | **Migrations**                  | The migration command, run before the switch, and how the plan previews its SQL: `"laravel"`, `"doctrine"` (a Symfony app), `"prisma"`, `"rails"` (PostgreSQL and SQLite) or `"none"`. A Laravel app runs `php artisan migrate --force` with a preview unless you say otherwise; `null` runs none. |
| `beforeSwitch`              | **Before switch**               | Commands run in the new release after the migrations, just before it goes live, such as caching the config.                                                                                                                                                                                        |
| `afterSwitch`               | **After switch**                | Commands run once it's live, such as restarting the queue workers.                                                                                                                                                                                                                                 |
| `healthCheck`               | **Health check**                | See [Health check](#health-check). None by default.                                                                                                                                                                                                                                                |
| `timeoutMinutes`            | **Timeout per stage (minutes)** | How long preparing, and going live, may each take on the server: 30 minutes by default, up to 240.                                                                                                                                                                                                 |
| `environments.<key>.path`   | **Path on the server**          | Where the environment lives on its server: an absolute path of at least two folders, such as `/var/www/shop`. An environment without a path isn't deployed.                                                                                                                                        |
| `environments.<key>.branch` | **Branch**                      | What a deploy fetches when you don't say: a branch, a tag or a commit. Left out, the repository's default branch, or `main`.                                                                                                                                                                       |

The keys under `environments` are the Project's [environment keys](../guide/projects.md#editing-environments). Each command line runs on its own, with bash, in the release's folder, and stops the deploy if it fails. It sees where it is in `DEPLOY_PATH`, `DEPLOY_RELEASE`, `DEPLOY_SHARED`, `DEPLOY_CURRENT`, `DEPLOY_PREVIOUS`, `DEPLOY_COMMIT`, `DEPLOY_BRANCH`, `DEPLOY_ENVIRONMENT` and `DEPLOY_ID`.

An environment can also list its [Servers](./several-servers.md) (`servers`), and say what the [Server page](./servers.md) sets up for it: its [site](./sites.md#a-site) (`site`), and its [workers and cron](./workers-and-cron.md) (`workers`, `schedule` and `cron`). The form has them under **Servers, site, workers and cron**. They're saved in the project file only: a deploy doesn't change them. Apply them from the Server's **Sites**, **Workers** and **Cron** tabs.

An environment can replace the recipe's `build`, `beforeSwitch`, `afterSwitch` or `healthCheck` with its own, under `environments.<key>.overrides`, such as `"overrides": { "healthCheck": null }` for one with no health check. The form doesn't show them, and keeps them as the file has them.

### Health check

A health check makes sure the new release works once it's live. Give it a **URL**, the **Expected status** (200 unless you say otherwise) and a **Timeout (seconds)** (30 unless you say otherwise).

The server requests the URL from its own web server, with curl, never through DNS or a CDN, every 2 seconds until the status matches or the time runs out. If it doesn't, the server switches `current` back to the release before, runs the **After switch** commands there, and the deploy fails with **The health check failed, so the server switched back to** that release. Migrations that ran stay. On the very first deploy there's no release to go back to, so the new one stays live.

Without a health check, a release that's broken stays live, and the plan warns you.

## Script

```json
"deploy": {
  "recipe": {
    "strategy": "script",
    "steps": ["git pull --ff-only", "composer install --no-dev", "php artisan migrate --force"],
    "timeoutMinutes": 30
  },
  "environments": {
    "production": { "path": "/var/www/shop", "branch": "main" }
  }
}
```

**Steps** (`steps`) are the commands, one per line, run in order in the environment's path, which must already hold a Git clone of the app. {brand} keeps its own files (the lock, each deploy's log and the team's history) in the clone's `.git/.<command>/`, so `git status` never shows them and nothing can commit them. Steps fetch the code themselves, as `git pull` does: `DEPLOY_BRANCH` holds the branch or tag you deployed. A script needs at least one step. Only `steps`, `timeoutMinutes` and `php` apply to it.

The path must be the clone's top folder, with a `.git` folder of its own. The **Layout** check fails these, and a script deploy to them stops before it runs anything:

- **A folder inside a bigger clone**, such as one app of a monorepo. {brand} finds its folder from the path alone, never from what the server answers, because it removes the lock there and finds each deploy's log there again after a restart. And every app in one clone would share a single lock and history. Deploy such an app from a clone whose top folder is the app.
- **A `.git` that is a link**, which could lead {brand}'s files anywhere on the server.
- **A linked worktree or a submodule**, whose `.git` is a file.

Script deploys made with earlier versions kept their files in the checkout's own `.<command>/` folder, beside the Project file. The **Layout** check warns while its `lock`, `runs` or `history.jsonl` are still there. Remove them once no deploy is running.

## Run a program?

Anyone who can change the repository can change the recipe, and the recipe runs commands on your servers. So nothing in it runs on a server until you allow it, on your computer, for that environment.

The first time, the target shows **Allow this recipe to run**, with its command lines. Click **Review and allow…** (or **Deploy**, which asks too) and {brand} shows a **Run a program?** dialog of your system's own: it says which Project and environment it will deploy, on which server, and lists everything that will run there:

- **In:** the path on the server;
- **Fetches from:** the repository, as the server will fetch it, or **Uploads from:** the Project folder, when [your computer uploads the code](./upload.md);
- **Health check:** the URL, when there is one;
- **Commands:** every command, in the order they run.

<!-- screenshot: deploy-run-program: the Run a program? box for shop · Production on the server shop-prod, with In, Fetches from, Health check and Commands -->

**Run** allows them and remembers it, on this computer, for that environment. **Cancel**, the default, allows nothing; {brand} asks again once you've changed the recipe or restarted.

When the strategy, a command line or the list it's in (a line moved from **Before switch** to **Build** runs earlier), the repository, the health check's URL, the migration preview, the shared paths or the PHP version change, or the environment's server or path, {brand} asks again before the next deploy. A teammate who changes the recipe can't make your computer run the change without you seeing it.

The box shows at most 40 lines, or 2,048 characters. A longer recipe can't be allowed: move long commands into a script in the repository, and call that.
