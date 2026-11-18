# Deploying

A deploy happens in three steps: {brand} **prepares** a release on the server while the live site carries on, shows you its **plan**, and makes it **live** only once you approve the plan. A [script](./recipe.md#script) deploy has nothing to prepare: its plan comes straight away. An environment with [several Servers](./several-servers.md) does each step on all of them, and switches them together.

## Deploy

Choose the environment in the list on the left and click **Deploy** (such as **Deploy develop**), or press <kbd>⇧⌘D</kbd> / <kbd>Ctrl+Shift+D</kbd> (**Deploy…** in the command palette). The **Deploy to** dialog says which server it prepares a release on.

1. Type the **Branch, tag or commit** to deploy, or leave it empty for the environment's branch.
2. Click **Deploy**.

The deploy opens over the target: what it deploys, such as `main@a1b2c3d`, its state, how long it has taken, its steps and its log. **Back to** the environment returns to the target; the deploy carries on.

## Prepare

Preparing a zero-downtime release changes nothing that's live. On the server, {brand}:

1. **Lock**: takes the server's [lock](#locks), so no one else deploys there meanwhile.
2. **Fetch**: updates the server's copy of the repository and finds the commit. A commit must be given by its full SHA, and be on one of its branches or tags.
3. **Check out**: writes the commit's files to a new folder in `releases/`, named after the time and the commit.
4. **Link shared paths**: links `.env`, `storage` and the recipe's other [shared paths](./recipe.md#zero-downtime) from `shared/`.
5. **Build**: runs the recipe's **Build** commands, one step each.
6. **Preview migrations**, when the recipe asks for it: lists the migrations to run, and the SQL they'll send, without running them. See [Migrations](#migrations).

If a step fails, or you cancel, the new release folder is removed, and the live site is as it was.

## The plan

Once the release is prepared, the deploy is **Waiting for approval**, and its plan is a page of its own: **Deploy main to Production**, with **The new release is built and ready. Nothing is live yet.** Its only buttons are **Discard plan** and **Deploy to Production**; **←** _environment_ goes back.

<DocsScreenshot name="deploy-plan-detail" alt="The plan of a deploy to Staging: What happens when you deploy, numbered from Run 1 database migration, with its destructive warning and SQL, to Check the site answers, then the warnings, the commits and build log folded open, Deploys here: confirm (default), and Discard plan and Deploy to Staging" caption="The plan" light-only />

- **What happens when you deploy**: what going live will run, as numbered steps in plain words, such as **Run 1 database migration**, **Switch the site to the new release**, **Check the site answers** (and that the site switches back if it doesn't) and **Remove releases older than the last few**. The migrations' step carries their warning and SQL: see below.
- **Warnings**, such as **This isn't the environment's branch.**, **Some migrations drop or delete data.** or **There is no health check, so a broken release stays live.**
- **The recipe changed since this machine's last deploy here**, with what changed, line by line.
- **The server will reach**: the hosts the server itself contacts, such as your Git host, Packagist and npm.
- **The commits, and the build log**, folded away: the branch or tag, the commit and its subject, how many commits it adds to the live release with their authors, the steps run so far, and the log.
- **Deploys here:** how careful the approval is, and where that comes from, and how many releases you can roll back to.

**Discard plan** throws the prepared release away. The plan holds for 15 minutes: after that, or if something it shows has changed, it says so, and **Refresh plan** checks it again before you can approve.

### Migrations

With a migration preview on (see [The recipe](./recipe.md#zero-downtime)), the migrations' step says how many are pending, and **Show the SQL it runs** shows each one's SQL. Nothing changes in your database to show it:

- **Laravel**: as Laravel's pretend mode records it. The migration runs against your database with every statement held back.
- **Doctrine (Symfony)**: as Doctrine Migrations' dry run collects it, in a read-only session. A migration whose own code writes through the connection fails the preview instead of writing.
- **Prisma**: each `migration.sql` Prisma hasn't applied, exactly as it runs it. The release needs the Prisma CLI in `node_modules`.
- **Rails** (PostgreSQL and SQLite): as each migration would send it, recorded instead of sent. The app boots in the environment your migrate command sets (`RAILS_ENV=production bin/rails db:migrate`), or the server's own. Its reads still reach the database, in a read-only session inside a transaction that's always rolled back, so a migration that writes some other way fails the preview instead of writing. The server needs `ruby`, as the migrate command does. Where it can't be exact:
  - A statement that depends on an earlier pending migration sees the database as it is now. A lookup of a table or column that migration adds fails the preview, and a read of rows it adds or changes finds them missing or unchanged.
  - On SQLite, Rails changes or removes a column by copying its table, which the preview can't show: the preview fails.
  - On MySQL and MariaDB, a schema change commits on its own and no rollback can undo it, so with migrations pending the preview refuses. So does SQL Server, which has no read-only session, and an app that migrates more than one database.

Statements that lose data come first, marked **drop**, **drops a column**, **truncate**, **deletes every row** or **no WHERE**, and the plan warns **Some migrations drop or delete data.** When the environment has a linked database connection, **Open in {applet.database}** shows the SQL there, read-only. Nothing runs there: the migrations run on deploy.

The plan may say instead:

- **No migrations to run.**
- **Migrations run without a preview.**, when the recipe turns the preview off, and for a script.
- **The migration preview failed:** and why, such as **The migration preview needs PHP 8.1 or newer.** Approving then needs at least the environment's name typed.

## Approve and go live

Click **Deploy to** the environment, such as **Deploy to Production**. {brand} then follows the **Deploy** rung of [the safety ladder](../guide/safety.md) for the environment:

| Environment                 | Out of the box    | What happens                                                                                     |
| --------------------------- | ----------------- | ------------------------------------------------------------------------------------------------ |
| Local, Development, Testing | **Allow**         | No question: the release goes live as soon as it's prepared. The plan still shows what ran.      |
| Staging                     | **Confirm**       | **Confirm: Deploy**, in the environment's colour, with a summary of the plan, then **Run**.      |
| Production                  | **Type the name** | The same, and **Run** stays disabled until you type the environment's key, such as `production`. |

<DocsScreenshot name="deploy-confirm" alt="Confirm: Deploy for shop · Fleet, with the plan’s summary, the team’s project file requiring it, Type fleet to confirm., the Name to type field, Cancel and Run" caption="Confirm: Deploy" light-only />

Change the rungs in **Settings → Protected environments**; a team can set a minimum in the project file (see [Team floors](../guide/safety.md#team-floors)). The approval and the deploy go on the Project's [timeline](../guide/projects.md#the-project-timeline).

Going live runs, on the server:

1. **Migrate**: the recipe's migration command.
2. **Before switch**: its **Before switch** commands.
3. **Switch**: points `current` at the new release, in one step. This is the moment it's live.
4. **After switch**: its **After switch** commands.
5. **Health check**, when the recipe has one: if it fails, the server switches back to the release before. See [Health check](./recipe.md#health-check).
6. **Prune releases**: removes the oldest releases beyond **Releases kept on the server**.
7. **Unlock**.

A deploy ends as **Succeeded**, **Failed** (with **Failed at** the step and its exit code), **Cancelled** or **Discarded**. {brand} notifies you when a deploy finishes, fails, or waits for your approval.

A deploy that failed shows **Investigate**, to find out why: **Open** for the environment's database and **New scratchpad**, each file and line of a stack trace in the step's last lines as a link that opens it in your editor, and **Compare** for the `.env` keys: those added, removed or changed since the release that was live before this deploy, by name (see [Keys changed since the last good deploy](./environment.md#keys-changed-since-the-last-good-deploy)).

The deploy runs on the server, not in {brand}: closing {brand}, or losing the connection, doesn't stop it. If the connection drops, {brand} reconnects for about a minute; after that, the deploy says **Lost contact with** the server, with **Reconnect**: it picks up the run where it is, and nothing runs again.

## Cancel

Click **Cancel**, or press <kbd>⌘.</kbd> / <kbd>Ctrl+.</kbd> (**Cancel deploy**). While the deploy waits for approval, the plan's **Discard plan** button and the shortcut do it:

- **While preparing**, or **waiting for approval**: the deploy stops and the prepared release is removed. Nothing live changed.
- **While migrating**: {brand} asks first. Cancelling stops the deploy before the switch, but migrations that already ran stay.
- **After the switch**: the new release stays live, and the deploy says so.

## The log

The **Log** shows what each step writes, as it runs. **Copy** copies it. A long log shows its last 10,000 lines.

The log lives on the server, in the deploy path, for the last 20 deploys; this computer keeps each deploy's steps, and the last lines of a step that failed. Before a line is written, the server masks, as `****`, the values of the `.env` keys whose names end in `PASSWORD`, `SECRET`, `KEY`, `TOKEN`, `PASS`, `DSN` or `AUTH`, such as `DB_PASSWORD` or `APP_KEY`, and the password in the URL of a key ending in `URL`, such as `DB_URL`. A value shorter than 6 characters isn't masked. {brand} never reads `.env` itself.

## Locks

Only one deploy runs on a server path at a time, from any computer. While one holds the lock, another says **Another deploy holds the server lock:** with who and since when. Who is your Git `user.name`, or else your user name on your computer, so your team can tell who is deploying.

That holds across the two [strategies](./recipe.md#zero-downtime-or-a-script) too, if someone changes the recipe's strategy while a deploy runs: a deploy waits while a deploy with the other strategy, or a script deploy from an earlier version, holds the path. It never breaks or removes that lock. The **Lock** check shows it, with where it is on the server.

A deploy left waiting for approval for 30 minutes gives way to the next one. If a deploy was abandoned, because it no longer runs on the server (such as after the server restarted) or it waited for approval for 30 minutes, the **Lock** check offers **Clear stale deploy lock**: the deploy that held the lock is gone, and clearing it lets a new deploy start. It removes the lock and that deploy's unfinished release, never the live one. Breaking a lock is a **Write** on the safety ladder, so on staging and production it asks first. {brand} then reads the lock again, and breaks it only if it's still that deploy's, unchanged and still abandoned; otherwise it says **The lock is still in use, so it can't be broken.**
