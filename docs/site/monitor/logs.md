# Logs

The **Logs** tab reads the logs of the server's services, stores them on your computer, and lets you search them.

## Sources

On the left, every log {applet.monitor} found, each with a switch:

- nginx's access and error logs, PHP-FPM's, and your Laravel app's `storage/logs`;
- MySQL's, MariaDB's, PostgreSQL's and Redis's logs;
- Supervisor programs' logs, such as queue workers;
- `auth.log` (sshd and sudo), the systemd journal, and Docker containers' output.

A source the login can't read says why, with its fix: usually a group to add (see [Watch a server](./watching.md#the-access-it-needs)), with the command and **Copy**. **Add a file…** adds another log by its path. {applet.monitor} reads a file you add as the login only, never as root.

## Reading

{applet.monitor} reads only what's new since the last check, follows a log when it's rotated, and never reads compressed files. A source that falls far behind skips ahead to its last 256 KiB and says how much it skipped. The first read of a source takes its last 256 KiB.

For your app's logs, {applet.monitor} masks the values of the app's `.env` on the server, before the lines leave it, when the login can read the `.env`. The values never reach your computer.

## Search

Search the stored lines, or narrow them by level (**Errors**, **Warnings**, **Info**), by source and by time. **Live** follows new lines every 5 seconds while the tab is open. A line opens to its details, such as a stack trace, with **Open error group** and **Copy**.

## What's stored

Before a line is stored, {applet.monitor} takes secrets out of it: tokens, passwords and keys in any form it recognises, secret values in URLs, and the values in SQL statements. Lines are kept on your computer for 7 days or up to 200 MiB per server, whichever comes first. From nginx's access log, only the 5xx lines are stored by default, though every request counts in the [Health](./health.md) charts. Settings → Tools → {applet.monitor} changes all three.
