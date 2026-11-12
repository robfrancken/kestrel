# {applet.deploy}

{applet.deploy} ({applet.deploy.descriptor}) is the {brand} applet for deploying a Project to its servers, and for looking after those servers. Link a Server to an environment, describe the deploy once in the project file, and deploy: {brand} prepares a new release on the server, shows you its plan, with the migrations it will run and the SQL they send, and makes it live only when you approve. The last releases stay on the server, for a rollback. On each Server's page, set up its site, PHP, certificate, services, workers, cron and firewall, each change shown exactly before it runs. Every feature is free.

Open it from the applet rail on the left of the window, or with <kbd>⌥⌘5</kbd> / <kbd>Ctrl+Alt+5</kbd>. It works on the [Project](../guide/projects.md) you're in: each of its environments is a place you can deploy to.

<DocsScreenshot name="deploy-plan" alt="A deploy to shop · Staging waiting for approval: Deploy develop to Staging, What happens when you deploy in numbered steps with the migration that drops legacy_sessions flagged, the warning that some migrations drop or delete data, and Discard plan and Deploy to Staging" caption="A deploy waiting for approval" />

## Targets

- [Targets](./targets.md#targets): each environment of the Project, with the Server linked to it.
- [Link a Server](./targets.md#link-a-server) to an environment, in the Projects overview.
- [What the server needs](./targets.md#what-the-server-needs): SSH, bash, git, and read access to your repository.
- [Checks](./targets.md#checks): read-only tests of the server before you deploy.
- [Several Servers](./several-servers.md) for one environment, switched together.

## The recipe

- [The recipe](./recipe.md): how to deploy, kept in the project file under `deploy`, for the whole team.
- [Zero downtime or a script](./recipe.md#zero-downtime-or-a-script): a new release folder for each deploy, or your own steps in place.
- [The Recipe tab](./recipe.md#the-recipe-tab): a form for every field, starting from what {brand} detects.
- [Run a program?](./recipe.md#run-a-program): nothing in the recipe runs on a server until you allow it, on your computer.
- [Uploading the code](./upload.md) from your computer, when the server shouldn't fetch it from the repository.

## Deploying

- [Deploy](./deploying.md#deploy) a branch, a tag or a commit.
- [Prepare](./deploying.md#prepare): the release is built on the server while the live site is untouched.
- [The plan](./deploying.md#the-plan): the commits, the migrations and their SQL, and warnings, before anything goes live.
- [Approve and go live](./deploying.md#approve-and-go-live), with the environment's name typed for production.
- [Cancel](./deploying.md#cancel) a deploy, and what it undoes.
- [The log](./deploying.md#the-log) of each step, with secrets masked.
- [Push-to-deploy](./push-to-deploy.md): GitHub Actions deploys each push to the branch, through a key that runs only the deploy script, for one commit already on the branch.

## Releases and rollback

- [Releases](./releases.md#releases): the ones the server keeps, and which is live.
- [Roll back](./releases.md#roll-back) to an earlier release.
- [History](./releases.md#history) from every machine that deploys there.
- [Home](./releases.md#on-home): how the latest deploy went, and a notice when it failed or waits for you.

## After a deploy

- [Smoke checks](./smoke-checks.md): read-only SQL and PHP checks of the live release, listed in the recipe and allowed with it.
- [Run them](./smoke-checks.md#run-them) on a press, or [after each deploy](./smoke-checks.md#after-each-deploy); a failed check offers [a rollback](./smoke-checks.md#when-a-check-fails), never by itself.
- [Logs](./logs.md): the app's, nginx's, PHP-FPM's and the workers' logs on the server, with the deploys between the lines.
- [Follow](./logs.md#read-and-follow) them as they're written, [masked twice](./logs.md#masked-twice), never stored.

## The environment

- [The .env file](./environment.md#the-env-file): its keys by name, and new values written straight to the server.
- [Keys changed since the last good deploy](./environment.md#keys-changed-since-the-last-good-deploy), when a deploy fails.
- [The deploy key](./environment.md#the-deploy-key) the server reads your repository with, and [trusting the git host](./environment.md#trust-the-git-host).

## Servers

- [The Server page](./servers.md): what's on a server, and every change shown before it runs.
- [Provisioning](./provisioning.md): a fresh Ubuntu server made ready to deploy to, or one set up by hand repaired, a part at a time.
- [Managed files and drift](./servers.md#managed-files-and-drift): what {brand} wrote, and what someone changed by hand since.
- [Sites, PHP and TLS](./sites.md): nginx and PHP-FPM for your app, PHP versions, and a Let's Encrypt certificate.
- [Services](./services.md): MySQL, MariaDB, PostgreSQL and Redis on the server.
- [Workers and cron](./workers-and-cron.md): queue workers under Supervisor, Laravel's scheduler and your own jobs.
- [The firewall](./firewall.md), which never locks you out.
- [Backups](./backups.md): timers on the server that dump a database on a schedule, with no password anywhere.
- [Heartbeats](./heartbeats.md): pings the server sends to a monitor such as Healthchecks.io, every few minutes or after a backup, its URL kept secret.
- [The security audit](./audit.md): a read-only look at sshd, the firewall, updates, sudo and the open ports, each fix through Provisioning.

## Not yet

{applet.deploy} deploys to any Linux server with bash, GNU coreutils and git, from a repository the server can reach. Setting a server up is narrower: [Provisioning](./provisioning.md) runs on Ubuntu 24.04 and 26.04 LTS, and [the Server page](./servers.md)'s changes need Ubuntu 24.04 or 26.04, or Debian 12. It doesn't deploy containers, Kubernetes or serverless apps, and it keeps no metrics or alerts of its own: [heartbeats](./heartbeats.md) report to a monitor you choose. [Push-to-deploy](./push-to-deploy.md) runs from GitHub Actions, for an environment with one Server.

## Settings

- **Settings → {applet.deploy}** sets how many deploys this computer remembers for each Project. See [Settings](../guide/settings.md#deploy).
- How careful {brand} is before a deploy is set by the **Deploy** rungs of [the safety ladder](../guide/safety.md), in **Settings → Protected environments**.
