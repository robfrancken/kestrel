# Runs and their output

A run sends the whole scratchpad to PHP where its [target](./targets.md) says, at the [run level](./query-lens.md#run-levels) chosen in its header, and shows what came back: the returned value, dumps, echoed output and the SQL queries it made.

## Run and cancel

Click **Run**, or press <kbd>⌘↩</kbd> on macOS or <kbd>Ctrl+Enter</kbd> on Windows and Linux, wherever the focus is in the scratchpad. **Changes to data** beside it sets the [run level](./query-lens.md#run-levels), and Run's tooltip names it: **Run read-only**, **Dry run** or **Run and commit**; where nothing is committed, such as plain PHP or a folder that isn't a Laravel app, it says just **Run**. The output appears on the right of the editor; drag the divider between them to resize them.

<DocsScreenshot name="code-run" alt="A run of the users scratchpad on the Local environment at Write: the code on the left, with 3 queries marked on line 1, the returned User #42 model on the Result tab with its attributes and its three posts, and the status line saying Finished in 301 ms · 3 queries · 2.94 ms · changes to data were kept" caption="A run, on the Result tab" />

- **Each run starts afresh.** Every run is a new PHP process, so nothing carries over from one run to the next: set up what you need in the scratchpad itself.
- **Your app is booted for you.** In a Laravel app, models, facades and helpers work as they do in `php artisan tinker`, and the app's classes need no `use` statement. Any other folder with Composer's `vendor` folder gets its autoloader; anywhere else, the code runs as plain PHP.
- **Nothing is installed or written.** {brand} pipes the code to `php` on the target. It adds nothing to your project, the container or the server.

While a run is going, the result card shows **Running** and the time so far, and **Cancel** stops it: click it, or press <kbd>⌘.</kbd> / <kbd>Ctrl+.</kbd>. The run ends as **Cancelled**.

### The time limit

A run that takes longer than the time limit is stopped, and ends as **Timed out**. The limit is 30 seconds; change it with **Time limit** in **Settings → {applet.code}** (up to 3,600 seconds). See [Settings](../guide/settings.md).

## The status line

The result card starts with how the last run went: a tile in green, red or amber, the outcome in a word, then badges, such as "Finished · 301 ms · 3 queries · 2.94 ms · Changes kept":

- how it ended: **Finished**, **Exception**, **Failed**, **Cancelled** or **Timed out**, then how long it took;
- the [query lens](./query-lens.md#badges-and-the-summary)'s summary, such as `3 queries · 2.94 ms`, when it made queries;
- what became of the data, by its [run level](./query-lens.md#run-levels): **Nothing changed** (Read-only), **Rolled back** (Dry run), **Changes kept** (Write), and **Applied** or **Not applied** after an [Apply](./query-lens.md#apply).

Point at it to see the PHP version the run used; the header's language chip shows it too. Where it ran is the **Runs in** pill under the scratchpad's name.

When a run finishes, the output tab with something to show comes to the front: **Result** for a value, an exception or a failure, else **Dumps**, **Output** or **Queries**, in that order. The tabs show how many dumps and queries the run made, when it made any, a dot on **Output** when it printed something, and a run that wrote adds a [Writes](./query-lens.md#dry-run-and-the-writes-tab) tab.

## Result

**Result** shows the value the code returns: what `return` returns, or else the value of the last statement. A variable on its own on the last line, such as `$user;`, is enough.

The value is a tree. Click the arrow beside a value to open or close it.

- **Models** show their class and key (`App\Models\User #42`), every attribute, and the relations that were loaded, marked **relation**. A model that isn't saved yet says **(not saved)**. Attributes the model hides from JSON (`$hidden`), such as a password hash, show too: mind that on a shared screen.
- **Collections and arrays** show their class or **array** and how many items they hold, such as `Collection (3)`. A long list opens 50 items at a time, with a button that shows the next 50.
- **Dates** show their date, time and timezone; enums show `Class::Case`; an object's protected and private properties are marked as such.
- **Big values are cut.** The tree goes six levels deep and keeps 500 items per list, 1 MB in all, and the first 10 kB of a long string. It says where it left something out.

### View as table

A list of models, or of arrays with the same keys, has a table button beside it: **View as table**. Click it to see the list as rows, with a column for each attribute or key, in the grid {applet.database} uses. It's read-only: select cells and copy them (also as CSV, JSON, Markdown or `INSERT` statements), and resize, pin or hide columns. Click the button again for the tree.

<DocsScreenshot name="code-result-table" alt="The Result tab with the user's posts shown as a table, with id, user_id and title columns and three rows" caption="View as table" light-only />

### Exceptions

When the code throws, **Result** shows the exception: its class in red, its message and where it was thrown. A place in your scratchpad reads as its name and line, such as "users, line 4".

- **Trace** lists the calls that led there. Runs of frames from `vendor` folders are folded into one line, such as "3 vendor frames": click it to see them.
- **Caused by** lists the exceptions that led to this one, if any.
- The line in your scratchpad is marked in the editor until the next run.
- **Open failing SQL in {applet.database}** shows when a query threw, such as one on a missing table. It opens the statement in {applet.database} with its values filled in and the failing place marked, without running it (see [Open failing SQL](./query-lens.md#open-failing-sql)).

<DocsScreenshot name="code-exception" alt="A run that threw: line 4 of the scratchpad marked in red in the editor, and the Result tab showing RuntimeException, its message, users, line 4, and a trace with one vendor frame folded" caption="An exception, on the Result tab" light-only />

### When a run can't start

If PHP couldn't run your code at all, the run ends as **Failed** and **Result** says why:

| Message                                                                                    | What to do                                                                                                              |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| PHP wasn't found. Install it, or set its path in Settings.                                 | Install PHP, or set **PHP binary** in **Settings → {applet.code}** (see [Which PHP runs](./targets.md#which-php-runs)). |
| This PHP is too old: {applet.code} needs PHP 8.1 or later.                                 | Install a newer PHP, or point **PHP binary** at one.                                                                    |
| The Project has no vendor folder. Run composer install.                                    | Run `composer install` in the Project folder.                                                                           |
| Docker isn't running. Start it, then run again.                                            | Start Docker.                                                                                                           |
| The Compose service isn't running. Start it, then run again.                               | Start the service, for example with `docker compose up -d` or `sail up -d`.                                             |
| The SSH connection to the Server failed.                                                   | Check the Server in [Settings → Servers](../guide/servers.md).                                                          |
| The app failed to boot.                                                                    | The app threw while starting; the details under the message say why.                                                    |
| This environment's target can't run. Check it with Configure target…                       | See [Targets](./targets.md#configure-a-target).                                                                         |
| Nothing ran: Read-only needs Laravel's database layer, and this is plain PHP.              | Plain PHP runs only at **Write** (see [Run levels](./query-lens.md#run-levels)).                                        |
| Nothing ran: a dry run needs Laravel's database layer to roll back, and this is plain PHP. | The same: choose **Write**.                                                                                             |

## Dumps

**Dumps** shows each `dump()` call's value as a card, side by side and numbered in the order they ran: a number or `true` big, an object, model, collection or array as its class and its first fields, with **Show all** for the whole tree. The copy button beside the number copies the value as text. `dd()` dumps its values and ends the run there, as a normal run.

<DocsScreenshot name="code-dumps" alt="The Dumps tab with Dump 1: an array of two items, orders 3 and active true" caption="The Dumps tab" light-only />

## Output

**Output** shows what the code echoed or printed, as it came. PHP's warnings and notices, which go to stderr, are marked in red with a bar beside them.

<DocsScreenshot name="code-output" alt="The Output tab showing Loaded 1 user" caption="The Output tab" light-only />

## Queries

**Queries** lists every query the app ran through Laravel's database layer, in order: the SQL with its `?` placeholders, the values bound to them, how long it took, where in your code it came from and the database connection's name. A run keeps its first 1,000 queries, and **Result** says when it left some out.

[The query lens](./query-lens.md) sums the queries up above the list, and badges the slow ones, the repeats and the N+1 loops. Each query's **⋯** menu opens it in {applet.database}, with its values filled in: **Explain in {applet.database}** to see its plan, or **Open in {applet.database}** for a plain query tab. Neither runs it. See [Explain and open in {applet.database}](./query-lens.md#explain).

<DocsScreenshot name="code-queries" alt="The Queries tab: the summary 3 queries · 2.94 ms, the Slow, Duplicates, N+1 and Writes chips, and three queries, each with its SQL, bindings, time bar, the sqlite connection, line 1 and a ⋯ menu" caption="The Queries tab" light-only />

## Run levels

The toolbar chooses how much a run may change in the database: **Read-only**, **Dry run** or **Write**. Production starts at Read-only and every other environment at Write. A Dry run lists its writes on a **Writes** tab and rolls them back; **Apply** then runs the same code again and keeps its changes if they match. [Run levels](./query-lens.md#run-levels) explains each level, what it guards and what asks first.

The levels cover the database only. Mail, jobs, HTTP calls, files and the cache happen for real at every level.

## History

**History**, on the right of the output tabs, opens the History panel beside the output. It lists the scratchpad's stored runs, newest first: when each one started and how it ended, then where it ran, its [run level](./query-lens.md#run-levels), how long it took and how many queries it made. **values not kept** marks a run stored without its values (see [What a stored run keeps](#what-a-stored-run-keeps)). **Show older runs** loads more.

Runs are stored on your computer, for each scratchpad, so they're still there after you quit. The panel reads them again when it opens and after each run. A scratchpad's tab that comes back when {brand} reopens shows its last run again, when its values were kept.

**Past runs**, under **History** in the scratchpads list, shows the runs this computer keeps of the scratchpads you see: runs today with the last week as a line, errors and rolled-back runs, then **All**, **Errors** or **Changed data**, a card per day. Each run shows its scratchpad, where it ran, its queries or that it failed, what became of the data (**Nothing changed**, **Read only**, **Rolled back**, **Changed**, **Error**) and the time; click one to open it read-only, in a tab named after its scratchpad and its time, such as "users · 09:41:00". In a Project, **Project timeline** at the top opens the Project's [timeline](../guide/projects.md#the-project-timeline) with only {applet.code}'s entries: its runs in protected environments, and its Dry runs and Applies.

<DocsScreenshot name="code-history-panel" alt="The History panel beside the output of the users scratchpad: Clear history… at the top, then five runs, newest first, each with its date and time, its outcome, Local, Write, its duration and its query count, and the newest run's menu open with View, Compare…, Replace the scratchpad’s code with this run’s, Copy as Markdown, Save as Markdown… and Delete…" caption="The History panel, with a run's menu" light-only />

Click a run to view it, or choose from its **⋯** menu:

- **View** shows the run's output again, read-only. A line above the output tabs says which run it is, such as "Showing the run from 14 Oct 2026, 09:41:00, read-only."; the editor keeps your current code. **Back to the latest run**, or the next run, returns to the latest one.
- **Compare…** compares the run with the one before it (see [Compare two runs](#compare-two-runs)).
- **Replace the scratchpad’s code with this run’s** puts the run's code in the editor, in place of what's there. One undo, <kbd>⌘Z</kbd> / <kbd>Ctrl+Z</kbd>, takes it back.
- **Copy as Markdown** copies the run as a Markdown document, and **Save as Markdown…** saves it as a `.md` file (see [Copy or save as Markdown](#copy-or-save-as-markdown)).
- **Delete…** deletes the run, after asking.

**Clear history…**, at the top of the panel, deletes every stored run of the scratchpad, after asking. Deleting a scratchpad deletes its history too, and removing a Project deletes the history of its shared scratchpads.

Deleted runs are gone for good, but not from the Project's [timeline](../guide/projects.md#the-project-timeline). The timeline has its own entry for each run in a protected environment, and for each Dry run and Apply, with the first 2 KB of the run's code. Deleting the run or clearing the history leaves that entry.

<DocsScreenshot name="code-history" alt="The output of the 09:41:00 run, with its User #42 model and its password redacted, under Back to the latest run, beside the scratchpad's current code and the History panel" caption="An earlier run, read-only" light-only />

### Compare two runs

**Compare…** shows two runs in place of the output: **After**, the run you chose, and **Before**, the one before it. Choose other runs in either list. The comparison has a part for each kind of output:

- **Result and dumps**: what changed in the returned values and dumps, as a tree. A changed value shows its old and its new value, and the parts that didn't change fold away. Lists of models are matched by class and key, so a model that moved in the list doesn't count as changed; in other lists, an item that moved changes every place after it.
- **Queries**: both [summary lines](./query-lens.md#badges-and-the-summary), and for each kind of query that ran a different number of times or for a different time, its count and time before and after. An N+1 group that appeared or went away is named.
- **Writes**: what each run changed, for each connection, table and kind of write.
- **Output** and **Code**: the lines added and removed.

A run stored without its values is compared on its queries, writes and code only, and the comparison says so. Close it to see the output again.

<DocsScreenshot name="code-diff" alt="Compare runs, with the 09:15 run as Before and the 09:20 run as After: the result changed from 3 to 2, the same query ran as often and as long, no writes, and no change to the output or the code" caption="Two runs compared" light-only />

### Copy or save as Markdown

The Markdown document has the scratchpad's name and the run's time as its title, a line with the Project, environment, target, level, outcome, duration and PHP version, then the code, the result as an indented tree, the query lens's summary with a table of the queries, the writes, the dumps, the output and the exception. It's cut at 5 MB, with a note saying so. **Save as Markdown…** asks where to save it, and writes only a `.md` file.

### Open a stored run

**Open a stored run…**, in the [command palette](../guide/command-palette.md), asks for a run's id and opens that run in a tab of its own: its code and its output, read-only, and **Open as scratchpad**, which starts a personal scratchpad with that code in the run's Project and environment. A run that has been deleted says so.

### What a stored run keeps

Two settings in **Settings → {applet.code}** decide what's stored (see [Settings](../guide/settings.md#code)):

| Setting                                           | What it does                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Keep the last** (`code.history.maxRuns`)        | Each scratchpad keeps its newest runs: 50 by default, up to 500, and 0 keeps none. A lower number removes the older runs at the scratchpad's next run.                                                                                                                                            |
| **Keep their output** (`code.history.keepOutput`) | **Outside protected environments** (the default), **Always** or **Never**. A run stored without its values keeps its code, when and where it ran, its queries' SQL, times and places, and its writes, but not its result, dumps, output, query values or exception message, which can quote them. |

- **Changing Keep run values applies to runs from then on.** Runs already stored keep what they kept: a stricter setting doesn't remove values from them. To remove those, delete the runs or clear the history.
- **Secrets are blanked**, as far as {applet.code} can tell, in stored runs, copies and saved Markdown: values under keys such as `password`, `secret`, `token`, `api_key` or `cookie`, model attributes that Laravel hides (`$hidden`), private keys, and query values for columns with such names show as **redacted**. The run on screen as it happens shows everything.
- All stored runs together take at most 256 MB; past that, the oldest go first.
