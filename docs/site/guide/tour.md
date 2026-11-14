# Try every tool in 15 minutes

This tour is for trying {brand} for the first time. You run it from the repository, start the test databases and servers, and make a small Laravel app to play with. Then you take each tool in turn, in the order the sidebar lists them, with a few steps each and what you should see. Each section ends with a link to that tool's guide, for everything the tour leaves out.

## Before you start

You need:

- the repository, with Node.js and pnpm (see [Development setup](../contributing/setup.md));
- Docker, with about 5 GB of memory to spare;
- PHP 8.3 or newer, Composer and npm on your computer;
- a GitHub account, and a pull request you may comment on, for {applet.review}.

### 1. Run {brand}

In the repository:

```bash
pnpm install
pnpm dev
```

{brand} opens on Home, which welcomes you. While it runs from the repository, it keeps its data in `.suite-dev` in your checkout, so the tour doesn't touch any other copy of {brand}.

### 2. Start the test environment

In a second terminal, in the repository:

```bash
pnpm test:env:up
```

It starts Docker containers of databases and SSH servers, which every checkout on your computer shares. The tour uses two of them, as `test/env/README.md` names them:

- `mysql80`: MySQL 8.0, at `127.0.0.1:33080`;
- `php-app`: an SSH server with PHP and a sample Git repository, at `127.0.0.1:22023`.

`pnpm test:env:up` prints a `FAIL` line for a container that doesn't start, such as `mssql2022` on some Macs. The tour doesn't need those.

The passwords are test values in `test/env/.env`. You need one later, `SUITE_MYSQL_PASSWORD`: look it up there when the tour asks for it. The SSH key is in `~/.suite-test-env/ssh/`.

### 3. Make a small Laravel app

Next to the repository, not inside it:

```bash
composer create-project laravel/laravel tour-site
cd tour-site
npm install
```

Then add this line to the end of `tour-site/routes/web.php`, so the app has a page that reads the database:

```php
Route::get('/users', fn () => App\Models\User::all());
```

### 4. Open it as a Project

A [Project](./projects.md) is a codebase's folder, as {brand} sees it, with its environments.

1. On Home, click **Open a project folder**, and choose the `tour-site` folder.
2. The **Open a project folder** dialog shows what {brand} found: Laravel, and the PHP version it asks for. The **Name** is `tour-site`.
3. Under **Environments**, it has **Local**. Click **Add an environment**, name the new one `Staging`, and pick **Staging** as its level. {applet.deploy} deploys there later.
4. Click **Open as Project**.

<DocsScreenshot name="open-folder" alt="The Open a project folder dialog for /Users/dev/Code/blog, with its name, what was detected in the folder and one Local environment" caption="Open a project folder" />

The top of the sidebar now shows **tour-site**, with **Local** under it: that line picks the environment you're working in.

## {applet.database}

Connect to the test MySQL, make a table, and change a row.

1. Click **{applet.database.descriptor}** in the sidebar, then **Add a database**. Choose the **MySQL** card, and paste `mysql://root@127.0.0.1:33080` into **Host**: {brand} fills in the host, the port and the user. Type the `SUITE_MYSQL_PASSWORD` value from `test/env/.env` into **Password**, name the connection `test-mysql`, and under **Environment** pick **Testing**.
2. Click **Test**: it says **Connected**, and each step of the connection is ticked. Click **Save and open**. The list on the left shows the server's databases.
3. Press <kbd>⌘T</kbd> / <kbd>Ctrl+T</kbd> for a new query tab and paste these lines. Then run them all: press <kbd>⇧⌘↩</kbd> / <kbd>Ctrl+Shift+Enter</kbd>, or choose **Run all** from the **···** menu beside **Run** (**Run** alone runs only the statement at the cursor):

   ```sql
   CREATE DATABASE tour;
   CREATE TABLE tour.notes (id INT PRIMARY KEY AUTO_INCREMENT, body VARCHAR(200) NOT NULL);
   INSERT INTO tour.notes (body) VALUES ('first'), ('second'), ('third');
   ```

4. In the list on the left, click **tour** to open it, then double-click the **notes** table under **Tables**. If **tour** isn't there yet, right-click any database in the list and choose **Refresh objects**. The table opens in a tab of its own, with its three rows.
5. Double-click the cell that says `second`, type something else, and press <kbd>Enter</kbd>. The cell is highlighted, and nothing is saved yet: a bar at the bottom of the table says **1 unsaved change**, with **Undo** and **Review**. Click **Review**: the dialog shows the change, and **Show the SQL that runs** shows the exact `UPDATE`. Click **Save 1 change**.

<DocsScreenshot name="table-review" alt="The orders table with three changes waiting, and the Save 3 changes to orders? dialog: a deleted row, two changed values, Show the SQL that runs open on a DELETE and two UPDATE statements, and Undo changes, Keep editing and Save 3 changes" caption="Reviewing changes before they're saved" light-only />

More: [{applet.database}](../database/index.md), and [Data grid and editing](../database/data-grid.md).

## {applet.code}

Run PHP against the app, and see what it did to the database.

1. Click **{applet.code.descriptor}** in the sidebar, then **New scratchpad**. Beside **Runs in**, it says where it runs: tour-site, Local, Laravel, on this computer.
2. Type these two lines:

   ```php
   dump(App\Models\User::count());
   App\Models\User::factory()->create();
   ```

3. Set **Changes to data** to **Rolled back**, and click **Run** (<kbd>⌘↩</kbd> / <kbd>Ctrl+Enter</kbd>). The tabs under the code show what came back: **Result** has the new user, **Dumps** has the count, **Queries** has the SQL, and **Writes** lists the row the run would insert. The status line above them says **Rolled back**.
4. Set **Changes to data** to **Blocked**, and run it again. This time the database refuses the write, {applet.code} says so above the result, and the status line says **Nothing changed**.
5. Set **Changes to data** to **Kept**, and run it once more. The user is saved: {applet.sites} shows it next.

<DocsScreenshot name="code-writes" alt="A users scratchpad with Changes to data set to Are rolled back, and the Writes tab: Dry run, rolled back, would delete 1 row in users" caption="A run whose changes were rolled back" light-only />

More: [{applet.code}](../code/index.md), and [Run levels](../code/query-lens.md#run-levels).

## {applet.sites}

Run the app, open it, and look at what a request did.

1. Click **{applet.sites.descriptor}** in the sidebar. It says tour-site has no site yet: click **Add tour-site as a site**. The **Add a site** dialog shows what {brand} found in the folder, and under **Starts with the site**, the processes it will run. Click **Add and start**.
2. The site's page says **Running**, with its address, `http://tour-site.localhost:8180`. Click **Open in browser**: Laravel's welcome page opens.
3. Back in {brand}, open the **Requests** tab. Click **Record queries, logs and mail**, then **Record and restart**.
4. In your browser, go to `http://tour-site.localhost:8180/users`: it lists the user {applet.code} saved. In {brand}, click the `GET /users` request, then its **Queries** tab. Each query shows its time and the line of code it came from.
5. Explain needs a connection to the site's database. In {applet.database}, click **Add a database**, choose **SQLite**, pick `tour-site/database/database.sqlite` as the **Database file**, and click **Save**. Then, back on the request, click **Explain in {applet.database}** on the `select * from "users"` query, and choose that connection. {applet.database} opens the query with its plan.

<DocsScreenshot name="sites-requests" alt="The Requests tab of the shop site: the list of requests, GET /orders chosen, and its Queries tab with each query's time, the line of code it came from, and Explain" caption="A site's requests" light-only />

More: [{applet.sites}](../sites/index.md), and [The request inspector](../sites/requests.md).

## {applet.review}

Test a pull request, record what worked and what didn't, and finish. Use a pull request you may comment on, such as one in a repository of your own.

1. Sign in: click **Settings** at the bottom of the sidebar, then **Accounts**, then **Add an account**. In the **Sign in to GitHub** dialog, click **Use a token instead**, paste a GitHub personal access token (the dialog lists what it needs), and click **Sign in with the token**.
2. Click **{applet.review.descriptor}** in the sidebar, then **Choose a repository**, and **Choose a repository…**. Type the repository as `owner/name` and click **Choose**. Click a pull request in the list.
3. Click **Start testing** (it names the commit, such as **Start testing 3f2a1c0**). Under **Where are you testing?**, click **Test at a URL…**, type `http://tour-site.localhost:8180`, and click **Save**.
4. On the first step of the checklist, click **Pass**: its circle turns into a green tick. On the next, click **Fail**, and type what you saw in the box that opens, **What did you see?**.
5. Click **Finish testing**. Under **Your verdict**, a failed step rules out **It works**: choose **Just a note**. **See exactly what's posted** unfolds exactly what GitHub will get. Click **Post to GitHub**, or **Keep testing** to leave without posting anything.

<DocsScreenshot name="review-checklist" alt="The Smoke test checklist: one step Passed, one Failed with the note The second order stays paid, Pass and Fail on the next step, and Add a step below" caption="A checklist part way through" light-only />

More: [{applet.review}](../review/index.md), and [Testing a pull request](../review/testing.md).

## {applet.deploy}

Link the test server to Staging, check it, and prepare a deploy without making it live.

1. Link a Server: on Home, click **Project**. On the **Staging** card, where it says **No server yet**, click **Link one**, then **Create new…**. Name it `php-app`, with **Host** `127.0.0.1`, **Port** `22023` and **User** `suite`. Set **Sign in with** to **Key file**, with the **Key file** `~/.suite-test-env/ssh/id_ed25519`, and **Environment** to Staging. Click **Save**. The first time {brand} reaches the server, it asks whether to trust its key: accept it.
2. Click **{applet.deploy.descriptor}** in the sidebar, then **Staging**. It says tour-site has no deploy recipe yet: click **Create recipe**. The form starts from what {brand} found in the folder. Change it for the test server:
   - **Repository**: `/srv/git/app.git`, the sample repository on the server;
   - **PHP version**: clear it, as the test server has a plain `php`;
   - **Build**: delete the `npm ci && npm run build` line, as the test server has no Node.js;
   - **Shared paths**, in the **More** fold: delete `.env`, as the sample app has none;
   - turn off **Run migrations before the switch**;
   - **Path on the server** for Staging, under **Environments**: `/srv/deploy/tour-staging`.

   Click **Save to project file**, then **Write and save**: {brand} writes the project file in `tour-site`. The **Recipe** tab now shows the recipe as a summary; **Edit recipe** opens the form again.

3. Open the **Checks** tab and click **Run checks**. It says how many of the server's checks pass, such as SSH, git and the path, and lists any that don't, each with what to do.
4. Click **Deploy main**, then **Deploy** in the **Deploy to Staging** dialog. The first time, {brand} shows every command the recipe will run on the server and asks before running them: click **Run**. The deploy fetches the code, checks it out in a new release folder and runs the build, while nothing live changes.
5. When the release is built, the deploy waits for your approval, and its page turns into the plan: **What happens when you deploy** lists, in plain words, what going live would do, with any warnings. Click **Discard plan** to throw the release away.

<DocsScreenshot name="deploy-plan-detail" alt="The plan of a deploy to Staging: Deploy develop to Staging, The new release is built and ready. Nothing is live yet., What happens when you deploy in numbered steps, and Discard plan and Deploy to Staging" caption="A deploy's plan, waiting for approval" light-only />

More: [{applet.deploy}](../deploy/index.md), [Targets](../deploy/targets.md) and [Deploying](../deploy/deploying.md).

## Home

Click **Home** in the sidebar, under the project, or press <kbd>⌥⌘0</kbd> / <kbd>Ctrl+Alt+0</kbd>. It's about tour-site now:

- its name, its folder and its environments, with **Project**, which opens the Project page;
- a count for each tool that has one, such as **Databases** or **Sites running**. Click one to open that tool;
- a card for each environment, with **Working here** on the one you're in;
- **Jump back in**: a row for each tool, saying how it stands, such as where its site runs or how the last deploy went. Click a row to open that tool;
- **Activity**: the newest things that happened in the Project.

More: [Home](./home.md).

## Settings

Click **Settings** at the bottom of the sidebar, or press <kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd>. Settings opens as a page, and changes apply as you make them.

- The pages are listed on the left in five groups: **You**, **Safety and privacy**, **Projects and servers**, **Tools** (a page for each tool) and **AI**.
- **Find a setting**, above the list, finds any setting by name. Try `theme`.
- <kbd>Esc</kbd>, **Home** or a tool in the sidebar takes you back.

More: [Settings and themes](./settings.md).

## Notifications

**Notifications**, at the bottom of the sidebar, lists long jobs that finished, such as a backup, and what needs you, such as a deploy waiting for your approval, with the number you haven't read. Click it: the deploy you prepared is there. Click a notification to open what it's about; **Mark all read** clears the count.

<DocsScreenshot name="notifications" alt="The bottom of the sidebar: Search, Notifications with the number unread, and Settings, with the notifications list open beside it" caption="The notifications list" light-only />

More: [Notifications](./window.md#notifications).

## When you're done

- `pnpm test:env:down` stops the test environment, for every checkout on your computer.
- Delete the `tour-site` folder, and the `tour` database if you like: `DROP DATABASE tour;` in {applet.database}.
- Found something wrong, or confusing? Open an issue on GitHub: that's what the tour is for.
