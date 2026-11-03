# Workers and cron

The [Server page](./servers.md)'s **Workers** and **Cron** tabs keep your app's queue workers running under Supervisor, and run Laravel's scheduler and your own jobs with cron, from the project file.

## In the project file

Each environment lists its own, beside its path. In the [Recipe tab](./recipe.md#the-recipe-tab), open **Servers, site, workers and cron** for the environment.

```json
"environments": {
  "production": {
    "path": "/var/www/shop",
    "workers": [{ "name": "queue", "processes": 2, "command": "php artisan queue:work --tries=3" }],
    "schedule": true,
    "cron": [{ "name": "report", "schedule": "0 3 * * 1-5", "command": "php artisan report:daily" }]
  }
}
```

| Key        | In the form                              | What it does                                                                                   |
| ---------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `workers`  | **Workers**                              | Programs kept running, each with a name, how many processes run at once, and its command line. |
| `schedule` | **Run Laravel's scheduler every minute** | Runs `php artisan schedule:run` every minute.                                                  |
| `cron`     | **Cron jobs**                            | Your own jobs, each with a name, five schedule fields and its command line.                    |

In the form, each worker is a line such as `queue 2 php artisan queue:work`, and each cron job a line such as `report 0 3 * * 1-5 php artisan report:daily`.

- **Names** are lowercase letters, digits and `-`, up to 32, each used once.
- **Schedules** are five fields of numbers, each `*`, a number, a range such as `1-5`, a step such as `*/15`, or a list of them, as cron reads them. Names such as `mon` and shortcuts such as `@daily` aren't taken.
- **Command lines** are one line each. A cron command can't hold a `%`, which cron reads as a new line; a worker's can't hold a `%`, or a space before `;` or `#`, which Supervisor would read as a comment.

They run in `current`, as the owner of the deploy path, never as root, with the recipe's PHP version first on the path.

## They're the recipe's commands

Worker and cron lines run on your server for as long as they're there, so they're part of the recipe you allow: the **Run a program?** box lists them under **Keeps running:** and **On a schedule:** (see [Run a program?](./recipe.md#run-a-program)). Until you allow the recipe for that environment, applying them says **This machine hasn't allowed the recipe's worker and cron lines for this environment.** A teammate who changes one can't make your computer apply it without asking you again.

## Workers

The **Workers** tab shows a card for each linked environment, each worker as **queue · runs 2 at once**, and how many of its processes are running, such as **2 of 2 processes running**.

<DocsScreenshot name="deploy-workers" alt="The Workers tab of shop-staging with shop · staging's card: queue · runs 2 at once, how many of its processes are running, Review changes and Restart, and its managed file Differs from the project file" caption="The Server page: Workers" light-only />

**Review changes** writes a Supervisor program for each worker, `/etc/supervisor/conf.d/<command>-var-www-shop-queue.conf`, named after the deploy path's folders and the worker's name. Supervisor restarts a process that stops, and stops a whole worker, its children included, when it goes. Its output goes to `/var/log/<command>/var-www-shop/queue.log`, in a folder only root can write, and the [Logs](./logs.md) tab shows it. The job checks the files with `supervisorctl avail`, then `supervisorctl update` starts, changes or stops the programs. A worker you take out of the project file is removed.

**Restart** restarts every process of the environment's workers, such as after a change to your app that they need. In a recipe, `php artisan queue:restart` in **After switch** does the same for Laravel's queue after each deploy.

## Cron

The **Cron** tab shows each linked environment's scheduler and jobs. **Review changes** writes one file, `/etc/cron.d/<command>-var-www-shop`, with a line for the scheduler when `schedule` is on, and one for each job, each run as the deploy path's owner in `current`:

```
* * * * * deploy cd /var/www/shop/current && php artisan schedule:run >/dev/null 2>&1
0 3 * * 1-5 deploy cd /var/www/shop/current && php artisan report:daily
```

cron reads the file again by itself: nothing needs reloading. With no scheduler and no jobs left, the file is removed.

On [the safety ladder](../guide/safety.md), applying workers or cron is a **Write**, removing workers is **Destructive**, and **Restart** is **Run code**.
