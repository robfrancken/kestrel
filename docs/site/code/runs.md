# Runs and their output

A run sends the whole scratchpad to PHP where its [target](./targets.md) says, and shows what came back: the returned value, dumps, echoed output and the SQL queries it made.

## Run and cancel

Click **Run**, or press <kbd>⌘↩</kbd> on macOS or <kbd>Ctrl+Enter</kbd> on Windows and Linux, wherever the focus is in the scratchpad. The output appears on the right of the editor; drag the divider between them to resize them.

<DocsScreenshot name="code-run" alt="A run of the users scratchpad on the Local environment: the code on the left, the returned User #42 model on the Result tab with its attributes and its three posts, and Done, 301 ms, PHP 8.3.12 and Local in the status line" caption="A run, on the Result tab" />

- **Each run starts afresh.** Every run is a new PHP process, so nothing carries over from one run to the next: set up what you need in the scratchpad itself.
- **Your app is booted for you.** In a Laravel app, models, facades and helpers work as they do in `php artisan tinker`, and the app's classes need no `use` statement. Any other folder with Composer's `vendor` folder gets its autoloader; anywhere else, the code runs as plain PHP.
- **Nothing is installed or written.** {brand} pipes the code to `php` on the target. It adds nothing to your project, the container or the server.

While a run is going, the status line shows **Running** and the time so far, and **Cancel** stops it: click it, or press <kbd>⌘.</kbd> / <kbd>Ctrl+.</kbd>. The run ends as **Cancelled**.

### The time limit

A run that takes longer than the time limit is stopped, and ends as **Timed out**. The limit is 30 seconds; change it with **Run time limit (seconds)** in **Settings → {applet.code}** (up to 3,600 seconds). See [Settings](../guide/settings.md).

## The status line

Under the output, the status line says how the last run went:

- how it ended: **Done**, **Exception**, **Failed**, **Cancelled** or **Timed out**;
- how long it took;
- the PHP version it ran on;
- where it ran: the environment, the folder, or **No folder**;
- **rolled back**, when [Roll back](#roll-back) undid its database changes.

When a run finishes, the output tab with something to show comes to the front: **Result** for a value, an exception or a failure, else **Dumps**, **Output** or **Queries**, in that order. The tabs show how many dumps and queries the run made.

## Result

**Result** shows the value the code returns: what `return` returns, or else the value of the last statement. A variable on its own on the last line, such as `$user;`, is enough.

The value is a tree. Click the arrow beside a value to open or close it.

- **Models** show their class and key (`App\Models\User #42`), every attribute, and the relations that were loaded, marked **relation**. A model that isn't saved yet says **(not saved)**. Attributes the model hides from JSON (`$hidden`), such as a password hash, show too: mind that on a shared screen.
- **Collections and arrays** show their class or **array** and how many items they hold, such as `Collection (3)`. A long list opens 50 items at a time, with a button that shows the next 50.
- **Dates** show their date, time and timezone; enums show `Class::Case`; an object's protected and private properties are marked as such.
- **Big values are cut.** The tree goes six levels deep and keeps 500 items per list, 1 MB in all, and the first 10 kB of a long string. It says where it left something out.

### View as table

A list of models, or of arrays with the same keys, has a table button beside it: **View as table**. Click it to see the list as rows, with a column for each attribute or key, in the grid {applet.database} uses. It's read-only: select cells and copy them (also as CSV, JSON, Markdown or `INSERT` statements), and resize, pin or hide columns. Click the button again for the tree.

<DocsScreenshot name="code-result-table" alt="The Result tab with the user's posts shown as a table, with id, user_id and title columns and three rows" caption="View as table" />

### Exceptions

When the code throws, **Result** shows the exception: its class in red, its message and where it was thrown. A place in your scratchpad reads as its name and line, such as "users, line 4".

- **Trace** lists the calls that led there. Runs of frames from `vendor` folders are folded into one line, such as "3 vendor frames": click it to see them.
- **Caused by** lists the exceptions that led to this one, if any.
- The line in your scratchpad is marked in the editor until the next run.

<DocsScreenshot name="code-exception" alt="A run that threw: line 4 of the scratchpad marked in red in the editor, and the Result tab showing RuntimeException, its message, users, line 4, and a trace with one vendor frame folded" caption="An exception, on the Result tab" />

### When a run can't start

If PHP couldn't run your code at all, the run ends as **Failed** and **Result** says why:

| Message                                                              | What to do                                                                                                              |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| PHP wasn't found. Install it, or set its path in Settings.           | Install PHP, or set **PHP binary** in **Settings → {applet.code}** (see [Which PHP runs](./targets.md#which-php-runs)). |
| This PHP is too old: {applet.code} needs PHP 8.1 or later.           | Install a newer PHP, or point **PHP binary** at one.                                                                    |
| The Project has no vendor folder. Run composer install.              | Run `composer install` in the Project folder.                                                                           |
| Docker isn't running. Start it, then run again.                      | Start Docker.                                                                                                           |
| The Compose service isn't running. Start it, then run again.         | Start the service, for example with `docker compose up -d` or `sail up -d`.                                             |
| The SSH connection to the Server failed.                             | Check the Server in [Settings → Servers](../guide/servers.md).                                                          |
| The app failed to boot.                                              | The app threw while starting; the details under the message say why.                                                    |
| This environment's target can't run. Check it with Configure target… | See [Targets](./targets.md#configure-a-target).                                                                         |

## Dumps

**Dumps** shows each `dump()` call's values, numbered in the order they ran, as trees like the result. `dd()` dumps its values and ends the run there, as a normal run.

<DocsScreenshot name="code-dumps" alt="The Dumps tab with Dump 1: an array of two items, orders 3 and active true" caption="The Dumps tab" />

## Output

**Output** shows what the code echoed or printed, as it came. PHP's warnings and notices, which go to stderr, are marked in red with a bar beside them.

<DocsScreenshot name="code-output" alt="The Output tab showing Loaded 1 user" caption="The Output tab" />

## Queries

**Queries** lists every query the app ran through Laravel's database layer, in order: the SQL with its `?` placeholders, the values bound to them, how long it took and the database connection's name. A run keeps its first 1,000 queries, and **Result** says when it left some out.

**Open in {applet.database}** switches to {applet.database} and opens the query in a new query tab, on the database connection linked to the run's environment. It doesn't run it: the SQL keeps its placeholders, so fill in the values from **Bindings** first. The button shows only when the environment has a linked connection (see [Links](../guide/projects.md#links)).

<DocsScreenshot name="code-queries" alt="The Queries tab with three queries: their SQL, bindings, time and the sqlite connection, each with Open in {applet.database}" caption="The Queries tab" />

## Roll back

Turn on **Roll back** in the toolbar to run the code inside a database transaction that's rolled back when the run ends, also after an exception. Every connection the app opens during the run is rolled back, so you can try out code that writes and see what it would do, without keeping the changes. The status line then says **rolled back**.

- **It covers the database only**, as the note beside it says. Files written, mail sent, jobs queued, cache entries and calls to other services happen for real.
- **It's on in protected environments**, which by default are staging and production (see [Protected environments](./targets.md#protected-environments)), and off elsewhere. Your choice holds for that tab and that target.
- **Plain PHP has nothing to roll back**, so the switch is off and disabled when {brand} can tell the folder isn't a Laravel app. When it can't tell beforehand (on a server or in a container), the run says "Nothing was rolled back: this is plain PHP, without Laravel's database."

## Run history

**History**, on the right of the toolbar, lists the scratchpad's last 20 runs in this window, newest first, with the time each one started, how it ended and how long it took.

<DocsScreenshot name="code-history-menu" alt="The History menu with the last 3 runs: Done at 09:44:10, Exception at 09:42:30 and Done at 09:41:00, each with its duration" caption="The History menu" />

Choose a run to see its output again, read-only. A line above the output tabs says which run you're looking at; the editor keeps your current code. **Back to the latest run**, or the next run, returns to the latest one.

<DocsScreenshot name="code-history" alt="The output of the 09:41:00 run with the line Showing the run from 09:41:00, read-only, and Back to the latest run, beside the scratchpad's current code" caption="An earlier run, read-only" />

The history is kept while the window is open; it isn't saved when you quit.
