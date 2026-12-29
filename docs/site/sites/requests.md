# The request inspector

The **Requests** tab of a site lists the requests your browser and other clients made to it through {brand}'s router, newest first. Click one to see it whole: its request and response, and, for a Laravel site that records its app side, the queries, log lines, exceptions, mail and queued jobs it caused. Everything stays on your computer.

<DocsScreenshot name="sites-requests" alt="shop’s Requests tab with the app side recorded: GET /orders picked, on its Queries tab, with a slow count query and the controller line it came from" caption="A site’s Requests tab" light-only />

## What is recorded

**Record requests**, at the top of the tab, is on for every site the router serves. Each request through the router is kept with its method, path, route, status and timing, its headers, and the start of its bodies. Requests made straight to a process's own port, not through the router, aren't seen.

**Record queries, logs and mail** turns on the app side, for a Laravel 10 or later site whose PHP runs in a process {brand} starts. {brand} explains what it does first, then restarts the site's PHP processes with its recorder loaded:

- each request then also shows the **queries** it ran, with their values, timings and the file and line in your code each came from;
- its **log** lines, **exceptions**, **mail** and **queued jobs**.

Nothing in the project changes: the recorder is {brand}'s own file, loaded only into the processes {brand} runs. **Stop recording the app (restarts PHP)** restarts them without it. The choice is remembered for the site, and a branch site takes its main site's.

The tab says why the app side isn't offered for a site that isn't Laravel, an older Laravel, a site under Octane, or one whose PHP {brand} doesn't start.

**Not recorded:**

- exceptions the app reports itself, with its own `report()`;
- requests that don't go through the router;
- anything a [share](#shares)'s visitors do, unless you tick **Record visitors** for that share.

## Reading a request

Each row shows the method, the path as it was asked for, with its query (`/search?q=shoes`), the status, how long it took and when it started. The list filters by path or route, by status (**OK** or **Errors (400+)**), and to requests **With errors**. **Errors today (status 400 and up)**, above the list and on the site's Overview, counts the same requests as **Errors (400+)**. Assets (scripts, styles, images) are hidden until you tick **Show assets**. **Load more** shows older requests.

A request opens on its **Request** tab. **Response**, **Queries**, **Logs**, **Exceptions**, **Mail** and **Jobs** each show their count:

- **Bodies** show as text only, the start of each up to 64 KiB. HTML shows as its source, never rendered. A binary or compressed body is named with its type and size.
- **Queries** show through the same query lens as {applet.code}'s runs: the summary line, then each query with its badges (**Duplicate**, **N+1**, **Slow**), its time, its values, and its origin. Click the origin to open the file at that line in [your editor](../guide/settings.md#opening-files-in-your-editor).
- **Copy SQL** copies a query. When a value was cut or redacted, the query says so, as it won't run as recorded.
- **Copy as cURL** copies the request as a `curl` command, without its redacted headers, and without the headers {brand}'s router added (`X-Forwarded-*`, `X-Request-Id`), so running it makes a fresh request.

## Explain a captured query {#explain}

**Explain in {applet.database}** on a captured query opens it in a query tab in {applet.database}, with its captured values filled in, as [{applet.code}'s query lens](../code/query-lens.md#explain) does. It opens on the connection linked to the site's environment, or asks you to pick one of your saved connections that fits, then shows the banner **Opened to show this statement's plan. Nothing has run yet.** Click **Show plan** to see its [plan](../database/query-plans.md). Only the plan is asked for, never `EXPLAIN ANALYZE`, through the connection's [safe mode](../database/safety.md).

The button is off, and says why, when a value was cut or redacted when it was captured, since the plan would be for other values, or when the query uses named placeholders whose names the capture doesn't keep. It doesn't show when none of your saved connections fits the query's database.

## Redaction

{brand} redacts in the core, before anything is stored, copied or shown:

- **headers:** `Cookie`, `Set-Cookie`, `Authorization`, and any header with a secret-looking name, read `[redacted]`;
- **query and form fields, and JSON keys** at any depth with a secret-looking name, Laravel's `_token` too, and a secret's confirmation field (`password_confirmation`);
- **free text** (log lines, exception messages, mail and text bodies): bearer tokens, JWTs, `key=value` pairs with a secret-looking key, and long runs of base64 or hex;
- **query values** that look like secrets (a password hash, a JWT, a long token), with the query marked as changed;
- **the site's own secrets:** the values of the secret-looking keys in its `.env` (`APP_KEY`, `DB_PASSWORD`, …), wherever they appear;
- **files** sent in a form keep only their name, type and size.

Personal data such as names and email addresses is kept, as a screenshot would keep it. The inspector is your own view of your own local site.

## How long requests are kept

- **A day**, then they go (**Settings → Recorded requests → Keep requests for**, 1 to 168 hours).
- **256 MB a site** (**Space per site**), 1 GiB in all: past it, the oldest requests go first. A body keeps its first 64 KiB (**Body kept of each request and response**).
- **Delete all requests…** deletes every request recorded for the site, not only the ones shown, after asking. This can't be undone. Removing a site deletes them too.
- Requests are kept unencrypted, in a folder only you can read, as {applet.sites}' logs are.

When the router is too busy to record without slowing your site down, it records nothing for a moment, and the tab says how many requests weren't recorded.

## Shares {#shares}

A [share](./sharing.md) of a site (**Share…**, in the site's **···** menu) records nothing by default: neither the router nor the app side records what its visitors do. Tick **Record visitors** in the share dialog to keep each visitor's requests, with their address, marked **Shared visitor**. It starts unticked again for every new share. The share's key is never recorded.
