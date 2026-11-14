# Smoke checks

Smoke checks are quick, read-only checks that the release that's live works: SQL on the environment's database, and PHP run in the release on its server. You list them in the [recipe](./recipe.md), and they run when you press **Run smoke checks**, or after each deploy if you ask. A check that fails offers a rollback; nothing rolls back by itself.

## In the project file

The checks go under the recipe's `smoke` key. An environment's `smokeAfterDeploy` runs them after each deploy there that succeeds:

```json
"deploy": {
  "recipe": {
    "strategy": "releases",
    "smoke": {
      "checks": [
        { "id": "users", "name": "Users table answers", "kind": "sql", "sql": "select count(*) from users", "expect": { "op": "gt", "value": 0 } },
        { "id": "failed-jobs", "name": "No failed jobs", "kind": "sql", "sql": "select id from failed_jobs", "expect": "noRows" },
        { "id": "boots", "name": "The app boots", "kind": "code", "code": "return config('queue.default');" }
      ]
    }
  },
  "environments": {
    "production": { "path": "/var/www/shop", "smokeAfterDeploy": true }
  }
}
```

| Key      | What it is                                                                                                                        |
| -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `id`     | Names the check in results and notifications: a lowercase letter, then lowercase letters, digits and `-`, up to 40, each id once. |
| `name`   | What the check shows as: one line, up to 80 characters.                                                                           |
| `kind`   | `sql` or `code`.                                                                                                                  |
| `sql`    | For `sql`: one statement that reads, run on the environment's linked database. See [SQL checks](#sql-checks).                     |
| `code`   | For `code`: PHP, as in a {applet.code} scratchpad, run in the live release on the server. See [Code checks](#code-checks).        |
| `expect` | What passes. Left out, `rows` for SQL and `noException` for code.                                                                 |

What `expect` takes:

- **SQL:** `"rows"`, at least one row; `"noRows"`, none; or `{ "op": …, "value": … }`, the first row's first value compared with `value` by `eq` (=), `ne` (≠), `gt` (>) or `lt` (<). `gt` and `lt` compare numbers.
- **Code:** `"noException"`, the code runs without throwing; or `"truthy"`, it returns a value PHP reads as true.

A recipe lists up to 20 checks, and each check's SQL or code is up to 4,000 characters, with no control characters but new lines and tabs. They run as written: {brand} never puts a value into them.

The [Recipe tab](./recipe.md#the-recipe-tab)'s form doesn't show the checks, and keeps them as the file has them.

## They're part of the recipe you allow

Smoke checks run against your live data, so the [**Run a program?**](./recipe.md#run-a-program) box lists them under **Checks after a deploy:**, each as its name and kind, such as **Users table answers (SQL):**, then every line it runs, with **Run after each deploy** when the environment has `smokeAfterDeploy`. Nothing runs until you allow it.

A new or changed check, or turning `smokeAfterDeploy` on, asks again. The checks' lines count toward the box's limit.

## Run them

The checks run against the release that's live:

- **The Smoke checks tab** of the target shows the recipe's checks, each with what it expects, such as **SQL · Expects rows**, and **Run smoke checks**. **Recent runs** lists the environment's last 10 runs on this computer, with their counts, **Run by you** or **After the deploy**, and when: click one to see its results.
- **A deploy that succeeded** shows them too, with the same button, when you open it.

Opening the tab, a deploy, or a link to its checks never runs them. **Run smoke checks** runs them one at a time, and a check that fails doesn't stop the rest. Each ends as:

- **Passed**;
- **Failed**: it ran, but didn't meet what it expects;
- **Error**: it couldn't run, and says why, such as **No database is linked to this environment.**;
- **Skipped**: it never started, such as when the run's time was up.

Each check may take 30 seconds (**Took longer than 30 seconds.**), and a run 3 minutes (**The run's 3 minutes were up.**). The run then shows **Passed**, **Failed** or **Couldn't all run**, with its counts, such as **3 passed · 1 failed**. It goes on the Project's [timeline](../guide/projects.md#the-project-timeline), and when a check failed or couldn't run, {brand} notifies you with the checks' names.

### After each deploy

With `smokeAfterDeploy`, each deploy to the environment that succeeds, its health check included, runs the checks by itself, under the same approval. The deploy stays **Succeeded** whatever they find: the run has its own result.

### When a check fails

A run that failed, or couldn't all run, shows **Roll back…**. It opens **Releases**, where you choose the release to [roll back](./releases.md#roll-back) to, with its own plan and approval. Nothing rolls back by itself.

## SQL checks

A `sql` check runs on the {applet.database} connection [linked](../guide/projects.md#links) to the Project environment, and reaches the server's database the way that connection does: through its own SSH hops, with its own saved password. {brand} never uses the app's credentials: the `.env` stays on the server. Without a linked connection, the check says **No database is linked to this environment.** A connection that isn't open is opened, asking for a password or a host key as usual.

Each statement goes through three checks:

1. Before anything is sent, it must be one statement that reads, with no `FOR UPDATE`, `FOR SHARE` or `LOCK IN SHARE MODE` and no `INTO`.
2. It passes the connection's safety gate as a read, which never asks.
3. It runs in a session made read-only first, rolled back after. MySQL, MariaDB, PostgreSQL and SQLite each have a read-only mode; on another database the check doesn't run (**Couldn't make this run read-only, so it didn't run.**).

A statement that isn't one read, or that the read-only session refuses, says **Refused: a smoke check may only read, or running code is blocked in this environment.** At most the first 100 rows are read.

## Code checks

A `code` check runs its PHP on the Server the deploy went to, in the live release, through {applet.code}'s server runner at the **Read-only** [run level](../code/query-lens.md#run-levels): the database refuses writes, and the run is rolled back. Read-only needs Laravel's database layer, so plain PHP doesn't run (**Couldn't make this run read-only, so it didn't run.**). Without the {applet.code} applet, code checks are skipped.

Read-only guards only the database. So a code check is refused before anything starts, with **Refused: a smoke check may only read, or running code is blocked in this environment.**, when:

- [{applet.code}'s lint](../code/query-lens.md#the-lint) finds anything in it, even a warning: a shell command, a file write, mail, a job, an HTTP call, a cache write or an Artisan command;
- the environment's **Run code** rung is **Block** on [the safety ladder](../guide/safety.md).

Allowing the recipe is your consent to its exact code: a check doesn't ask again at the **Run code** rung.

## What a result keeps

A result never holds your data as text:

- **SQL:** how many rows came back, up to 100; the first value, when it's a number or a boolean; whether it matched; and an error's code, such as an SQLSTATE, never its message.
- **Code:** the type the code returned, such as **Returned an integer 42**; its value, when it's a number or a boolean; and the class of what it threw, such as **Threw Illuminate\Database\QueryException**, never its message.

Text is compared with what the check expects, then dropped: it's never kept or shown. This computer keeps the last 10 runs for each environment.

## Known limits

- **Only the live release, deployed from here.** {brand} finds the deploy that's live in this computer's records, so the checks run against a release this computer deployed. Not while a deploy to the environment is in progress, nor for a deploy that went to another Server or path than the environment's now: **Smoke checks run only against the release that's live now…** Before each code check, {brand} also reads which release the Server's `current` points to. If another computer deployed since, that check doesn't run: **Didn't run: this deploy's release isn't live on the server any more.**
- **The lint is advisory.** It can miss dynamic calls, such as `$model->{$method}()`, and code in your app's files. Write code checks that only read.
