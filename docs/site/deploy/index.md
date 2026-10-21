# {applet.deploy}

{applet.deploy} ({applet.deploy.descriptor}) is the {brand} applet for deploying a Project to its servers. Link a Server to an environment, describe the deploy once in the project file, and deploy: {brand} prepares a new release on the server, shows you its plan, with the migrations it will run and the SQL they send, and makes it live only when you approve. The last releases stay on the server, for a rollback. Every feature is free.

Open it from the applet rail on the left of the window, or with <kbd>⌥⌘5</kbd> / <kbd>Ctrl+Alt+5</kbd>. It works on the [Project](../guide/projects.md) you're in: each of its environments is a place you can deploy to.

<!-- screenshot: deploy-plan: a deploy to shop · Production waiting for approval: the commit, 3 commits since the live release, 2 pending migrations with their SQL, the warnings and Deploy to Production -->

## Targets

- [Targets](./targets.md#targets): each environment of the Project, with the Server linked to it.
- [Link a Server](./targets.md#link-a-server) to an environment, in the Projects overview.
- [What the server needs](./targets.md#what-the-server-needs): SSH, bash, git, and read access to your repository.
- [Checks](./targets.md#checks): read-only tests of the server before you deploy.

## The recipe

- [The recipe](./recipe.md): how to deploy, kept in the project file under `deploy`, for the whole team.
- [Zero downtime or a script](./recipe.md#zero-downtime-or-a-script): a new release folder for each deploy, or your own steps in place.
- [The Recipe tab](./recipe.md#the-recipe-tab): a form for every field, starting from what {brand} detects.
- [Run a program?](./recipe.md#run-a-program): nothing in the recipe runs on a server until you allow it, on your computer.

## Deploying

- [Deploy](./deploying.md#deploy) a branch, a tag or a commit.
- [Prepare](./deploying.md#prepare): the release is built on the server while the live site is untouched.
- [The plan](./deploying.md#the-plan): the commits, the migrations and their SQL, and warnings, before anything goes live.
- [Approve and go live](./deploying.md#approve-and-go-live), with the environment's name typed for production.
- [Cancel](./deploying.md#cancel) a deploy, and what it undoes.
- [The log](./deploying.md#the-log) of each step, with secrets masked.

## Releases and rollback

- [Releases](./releases.md#releases): the ones the server keeps, and which is live.
- [Roll back](./releases.md#roll-back) to an earlier release.
- [History](./releases.md#history) from every machine that deploys there.

## Not yet

{applet.deploy} is new. It deploys to one Server for each environment, from a repository the server can reach. It doesn't set up servers, web servers or databases, edit `.env` files on a server, or deploy from {applet.review}.

## Settings

- **Settings → {applet.deploy}** sets how many deploys this computer remembers for each Project. See [Settings](../guide/settings.md#deploy).
- How careful {brand} is before a deploy is set by the **Deploy** rungs of [the safety ladder](../guide/safety.md), in **Settings → Protected environments**.
