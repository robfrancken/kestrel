# Run branch

**Run branch** serves another branch of a Project's site beside the main one: in a git worktree of its own, with its own `.env`, its own database and its own address, such as `http://feature-x.shop.localhost:8180`. The main site is the Project's site in the environment you're in. Your main folder, its `.env` and its database are never changed.

## Run a branch

Open the **Run branch** dialog from:

- **Run a branch…** in a site's **···** menu;
- the command palette: **run branch** _name_ opens it for that branch of the environment's site;
- {applet.review}'s [Run locally](../review/testing.md#run-locally), filled in with the pull request.

In the dialog:

- **Branch or pull request:** a local branch such as `feature-x`, a remote one such as `origin/feature-x`, or a pull request as `#128`.
- **Its database:** **A copy of the main database** or **Fresh, from migrations and seeds** (the default); under **More**, **Fresh, from migrations only** or **Empty**. The [recipe](./recipe.md)'s **Run branch** section can choose another default.

{brand} then works out the plan before anything runs. The dialog says where the branch will open, such as **It will open at http://feature-x.shop.localhost:8180 in about a minute.**, and what to know first. **What it will do** shows the rest:

- **Address**, **Worktree** and **Commit**;
- **Before you run it:** what to know first, such as **The branch's lockfiles differ from the main folder's, so its packages are installed afresh.**;
- **Steps**, each marked **Reaches the network** when it does;
- **.env changes**, with the old and new value of each line it changes. A value that looks like a secret shows as `••••`;
- the SQL that creates the branch's database.

<DocsScreenshot name="sites-branch" alt="Run a branch of shop, for feature-y: the branch, its database as two choices, and where it will open" caption="Run a branch" light-only />

Nothing runs until you press **Run** _branch_, which asks as the [safety ladder](../guide/safety.md) says for the environment. If the folder changed since the plan was made, {brand} says **The plan changed since you reviewed it. Review it again before running it.**

## What a run does

The steps, in order:

1. **Fetch the branch**, when it isn't local, or for a pull request.
2. **Create the worktree**, in the **Folder for branch checkouts** from [Settings](../guide/settings.md#sites): a `<project>.worktrees` folder next to the Project's folder, out of the box.
3. **Write the branch's .env:** a copy of the main folder's `.env` (else its `.env.example`), line by line, keeping comments and order. `APP_URL` becomes the branch's address and `DB_DATABASE` its database, `SESSION_DOMAIN` goes, then the recipe's `.env` values apply.
4. **Install Composer packages** and **Install JavaScript packages:** when the lockfile is the main folder's and the disk can clone files (APFS, Btrfs and XFS), `vendor/` and `node_modules/` are cloned in moments. Otherwise they install with the lockfile's own command, such as `composer install` or `npm ci`.
5. **Create the database:**
   - **SQLite:** a copy of the main file for **A copy of the main database**, else an empty file in the worktree.
   - **MySQL, MariaDB and PostgreSQL:** `CREATE DATABASE`, through the {applet.database} connection linked to the environment and its [safety](../guide/safety.md) checks. The name is the main database's with the branch's, such as `shop_feature_x`. **A copy of the main database** copies it there.
6. **Migrate** and **Seed**, with `php artisan migrate --force` and `php artisan db:seed --force`.
7. **Setup command** and **Build command**, from the recipe. A Vite project with none builds with its package manager's `run build`, so the branch site runs without a dev server.
8. **Start the site**, on ports of its own.

The dialog follows each step: **Waiting**, **Running**, **Done**, **Failed** or **Skipped**, with **Show log**. **Cancel run** stops the running step and keeps what was done: remove the branch site to clean it up. A notification says when the run is done, or which step failed, and the Project's timeline keeps each run.

The branch site is listed under its main site in the sidebar. Its view shows its **Branch**, **Commit** and **Worktree**, and **Runs** opens its runs on the timeline. It runs the main site's [recipe](./recipe.md), from the main folder's project file, never the branch's, under the same [Run a program?](./recipe.md#run-a-program) approval.

## Pull requests

A pull request (`#128`, or a GitLab merge request) is fetched from its own ref and checked out at its commit. Its code may be someone else's:

- the plan says so, as **This runs code from @author's fork…**;
- passwords and keys in your `.env`, such as mail, payment and API keys, are left empty in the branch's `.env`;
- **A copy of the main database** is refused: choose seed, migrate or empty.

## Update a branch site

**Run branch** for a branch that already has a site plans **Update** _name_ instead: fetch the new commit, check it out in the same worktree, install only what its lockfiles changed, migrate (never seed), build, and restart. Its database and `.env` stay as they are. Changes in the worktree you haven't committed are kept, unless the new commit changes the same files: then the update stops at the checkout.

## Reset the database {#reset}

**Reset database…** in the branch site's view drops the branch's database and creates it again, then migrates, seeds and runs its setup commands. When the first run seeded a MySQL, MariaDB or PostgreSQL database, {brand} took a snapshot of it then, and a reset restores that snapshot instead. The branch site's [Snapshots tab](./snapshots.md) lists its snapshots. A reset deletes the branch's data, so it asks as the safety ladder says for a destructive change.

## Remove a branch site {#remove}

**Remove…** in the branch site's view plans the removal, and shows it first:

- the site stops;
- its database is dropped only if {brand} created it and it isn't the main site's; otherwise the step is skipped, and says why;
- the worktree is removed. With changes you haven't committed, the plan says that removing it deletes them, and asks you to type to confirm;
- the site and its snapshots are forgotten.

The git branch itself stays: {brand} never deletes a branch.

## Limits

- **A linked connection** for MySQL, MariaDB and PostgreSQL: without one, the plan says {brand} can't create the branch's database. Link one in the [Project overview](../guide/projects.md).
- **One site per branch:** running a branch that has a site updates it.
- **Worktrees you made yourself** run as branch sites too, but Run branch never updates, resets or removes them: see [Worktrees you made yourself](./simple-mode.md#worktrees).
- **Without the router**, a branch site answers only on its own `127.0.0.1` port.

## Image sites

{applet.review}'s **Run image** runs a pull request's image, built by your CI, as a site beside the Project's main one, such as `pr-128-image.shop.localhost`. The **Run image** dialog shows the plan first: the image by its digest, the registry it's pulled from, the runtime (Docker or Podman), its port, and every value that goes into the container. Nothing runs until you press **Run image** and confirm.

The image runs untrusted, like a fork's branch:

- Your container runtime pulls it, by its digest only, with its own login for a private registry. {brand} keeps no registry password.
- Its port is published on this computer only, it runs on the runtime's own network, and nothing of yours is mounted into it.
- No secret goes in: only `APP_ENV=preview` and the non-secret values of the project file's `sites.image.env`.
- It brings its own database, which goes with the container.

The project file's `sites.image` sets the image's `port` (8080 when it names none), `env`, and the `healthPath` the run waits for. Running a newer image of the same pull request replaces the container and its data. **Remove** takes the container and its volumes away.

An image site runs only while its container does. After your computer restarts, or your container runtime does, the site reads as **Stopped** and its address doesn't answer: {brand} never starts the container again by itself. **Run again** plans the same image again, as the first run did, and nothing runs until you press **Run image** and confirm.

The site's logs list **Image run** beside its others: what the runtime said while it pulled and started the image, with passwords in addresses and token-like values hidden.
