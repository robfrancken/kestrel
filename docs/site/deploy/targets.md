# Targets

A **target** is somewhere {applet.deploy} deploys to: one environment of the [Project](../guide/projects.md) you're in, the [Server](../guide/servers.md) linked to it, and the folder on that server the [recipe](./recipe.md) names for it.

## Targets

The list of **Environments** on the left shows each of the Project's environments by name, with a coloured dot on staging and production, how its last deploy went in a word, such as **Failed**, and the server and folder it deploys to (such as **shop-prod · /var/www/shop**), or **No server linked**. The Project's servers are at its foot. With **No Project**, the list shows the servers that belong to no Project, and the page says **Deploys belong to a Project.**, with **Choose a Project…** when you have Projects, or **Open a project folder…** when you have none. **Settings → Servers** lists every server.

Click an environment to open its page. Its header says what's live, such as **Fix VAT rounding is live, deployed by ana 1h ago.**, with **Deploy** and the branch it deploys, such as **Deploy develop**. Its **···** menu holds **Roll back…** and **Run checks**. When the last deploy failed, a notice says so, with **See what happened**.

**Waiting to go out from** _branch_ lists the commits on the environment's branch that aren't live yet, newest first, each with its author. A commit whose migration can delete data says so in amber, such as **Its migration 2026_10_19_084200_drop_legacy_sessions_table can delete data**. That's a quick read of the migration's code; the deploy's plan checks the real SQL before anything runs (see [Approve and go live](./deploying.md#approve-and-go-live)). The list comes from this computer's copy of the branch, as the line under it says, so pull the branch to see what teammates pushed. When this computer has no such branch, or its copy doesn't have the live commit yet, a line says so and what to do.

**Recent deploys** lists this computer's deploys and rollbacks there, newest first, each with how it went and when. **Show in timeline** opens the Project's [timeline](../guide/projects.md#the-project-timeline). The line at the foot names the server and folder, how careful a deploy there is, such as **Deploys: type to confirm** (see [Approve and go live](./deploying.md#approve-and-go-live)), and its tabs, right under the header:

- **Overview**: what is live, what waits to go out and the recent deploys, as above.
- **Releases**: what the server keeps. See [Releases and rollback](./releases.md).
- **Recipe**: how to deploy. See [The recipe](./recipe.md).
- **Checks**: tests of the server, then the read-only [smoke checks](./smoke-checks.md) of the live release. See [Checks](#checks).
- **Logs**: the server's logs for the environment, with the deploys between the lines. See [Logs](./logs.md).
- **Push to deploy**: push-to-deploy from GitHub Actions. See [Push-to-deploy](./push-to-deploy.md).

The app's `.env` on the server, and the server's deploy key, open from **.env on the server…** in the toolbar's **···** menu. See [.env and the deploy key](./environment.md).

<DocsScreenshot name="deploy-target" alt="The Staging page of shop: what is live, Deploy develop, the notice that the last deploy failed with See what happened, Waiting to go out from develop with two commits, one flagged because its migration can delete data, Recent deploys with two deploys, and the line naming shop-staging · /var/www/shop-staging and Deploys: confirm" caption="A target: Staging" light-only />

When an environment can't be deployed to yet, the target says why, with the one thing to do next:

| It says                                                         | Do this                                                                                                    |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **… has no deploy recipe yet.**                                 | **Create recipe**: see [The recipe](./recipe.md).                                                          |
| **The deploy recipe doesn't say where … deploys to yet.**       | **Add … to the recipe**: give the environment its path on the server.                                      |
| **The deploy recipe in the project file is invalid: …**         | **Open in editor**, and fix the key it names.                                                              |
| **Link a server to … to deploy there.**                         | **Link server…**: see [Link a Server](#link-a-server).                                                     |
| **The recipe lists a Server for … that isn't linked to it.**    | Link that Server, or take it out of the recipe's **Servers**: see [Several Servers](./several-servers.md). |
| **A Server linked to … isn't in the recipe's list of Servers.** | Add its host to the recipe's **Servers**, or unlink it.                                                    |
| **Allow this recipe to run**                                    | **Review and allow…**: see [Run a program?](./recipe.md#run-a-program).                                    |

## Link a Server

{applet.deploy} deploys to the [Server](../guide/servers.md) linked to the environment, the same link {applet.code} uses to run scratchpads there. Link one in the [Projects overview](../guide/projects.md#links): **Link existing…** on the environment's card, or **Create new…** to add the server and link it. **Link server…** on the target takes you there.

An environment deploys to every Server linked to it: one, or [several](./several-servers.md). Servers and their links are personal: each person on the team adds their own and links it, and the [recipe](./recipe.md) in the project file says where on the server the app lives.

{brand} reaches the server over SSH, through its jump hosts, as the Server is set up. It never connects to your Git host, a package registry or your site from your computer: the server does that itself.

## What the server needs

- **SSH** access, as the Server's user, with write access to the deploy path, such as `/var/www/shop`.
- **bash**, the GNU core utilities and **git**. **curl** too, for a [health check](./recipe.md#health-check).
- **Read access to the repository** from the server itself, such as a deploy key on GitHub, and the Git host's key trusted there once. The **Environment** tab makes the [deploy key](./environment.md#the-deploy-key) on the server for you, and [trusts the git host](./environment.md#trust-the-git-host). {brand} doesn't forward your SSH agent.
- What your recipe's commands use, such as PHP, Composer and Node.js.
- For a zero-downtime deploy, a deploy path that's empty or new: {brand} creates `releases/`, `shared/` and `current` in it. It never moves an existing site aside for you.
- The app's `.env`, in `shared/.env`. The first deploy copies the release's own `.env` there if it has one; else, create it from the [Environment tab](./environment.md#the-env-file).

A deploy installs nothing on the server: {brand} sends each step's script over SSH. To set up its web server, PHP and the rest, see [The Server page](./servers.md).

## Checks

The **Checks** tab, **Run checks** in the environment's **···** menu, or **Run server checks** in the command palette, tests the target with read-only commands on the server: **Run checks** runs them again. Each says **OK**, **Warning** or **Failed**, with what to do:

<DocsScreenshot name="deploy-checks" alt="The Checks tab of shop · Production: SSH, bash, git, Repository, Path, Layout, shared/.env, PHP, Composer, curl, Free disk and Current release OK, Lock a Warning held by sam’s prepared deploy, and Clear stale deploy lock" caption="The Checks tab" light-only />

| Check                 | What it tests                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| **SSH**               | That {brand} reaches the server. When it doesn't, the other checks don't run.                                  |
| **bash**, **git**     | That they're installed.                                                                                        |
| **Repository**        | That the server can read the repository, with `git ls-remote`.                                                 |
| **Path**              | That the deploy path exists, or can be created, and is writable.                                               |
| **Layout**            | That the path holds `releases/`, `shared/` and `current`, or is new; for a script, the Git clone's top folder. |
| **shared/.env**       | That the app's `.env` is there. {brand} only checks that the file exists; it never reads it.                   |
| **PHP**, **Composer** | That they're installed: a failure if the recipe uses them, else a warning. `php8.3` if it asks for PHP 8.3.    |
| **curl**              | That it's installed, for the health check.                                                                     |
| **Free disk**         | That there's room to build a release: a warning under 1 GB, a failure under 0.1 GB.                            |
| **Lock**              | Whether a deploy holds the server, by whom and since when. See [Locks](./deploying.md#locks).                  |
| **Current release**   | Which release is live.                                                                                         |
