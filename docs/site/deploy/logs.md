# Logs

The target's **Logs** tab shows the environment's logs on its server: the app's, nginx's, PHP-FPM's and each worker's, with the deploys and rollbacks between the lines. It only reads: nothing is stored, and every line is masked before it reaches the window.

## The logs

The tab lists the environment's logs, from the project file: never a path you type. Hover a log's name to see its path.

| Log                                | What it reads                                                                                                                     | Read as           |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **App log**                        | Laravel's log in the live release's `storage/logs`: `laravel.log` or a daily `laravel-YYYY-MM-DD.log`, whichever was written last | The Server's user |
| **nginx access**, **nginx errors** | The site's own logs, `/var/log/nginx/<command>-var-www-shop.access.log` and `.error.log` (see [Sites](./sites.md#a-site))         | root              |
| **PHP-FPM**                        | `/var/log/php8.3-fpm.log`, for the site's PHP version, else the recipe's                                                          | root              |
| **Worker** and its name            | Each [worker](./workers-and-cron.md#workers)'s output, `/var/log/<command>/var-www-shop/<worker>.log`                             | root              |

For a [script](./recipe.md#script), the app log is in the environment's path rather than the release. A log that can't be read says why:

- **The file isn't there yet.**
- **Needs root, and this login's sudo asks for a password.**
- **Not read: it's a link, its folder isn't root's alone, or this login is root.** See [What the server needs](#what-the-server-needs).
- **This environment has no site.** or **This environment has no PHP version.**

With [several Servers](./several-servers.md), **Server** chooses whose logs to show.

<DocsScreenshot name="deploy-logs" alt="The Logs tab of shop · Staging with App log and nginx errors ticked and Follow on: the app log’s lines and nginx’s upstream timed out merged by time, a deploy marker among them, and the followed Order 1044 paid line" caption="The Logs tab" light-only />

## Read and follow

Tick the logs to show, up to 4 at once (**Up to 4 logs at once.**). Lines from several logs are merged by time, each with its log's name.

- **The first read** is each log's last 256 KiB, at most 2,000 lines. **Load earlier lines** reads further back. The tab keeps each log's newest 5,000 lines.
- **Follow** shows new lines as the server writes them. It's off until you press it, and stops when you press it again, untick a log, switch the environment or Server, leave the tab, or close the window.
- **After 30 minutes**, a follow stops by itself: **Following … stopped after 30 minutes.**, with **Keep following**. It also stops when the log goes, or its folder is no longer safe to read.
- **A busy log** sends at most 64 KiB a second. Past that, lines are skipped and counted, such as **12 lines skipped to keep up**.
- **A long line** is cut at 4 KiB and marked **cut**.

**Refresh** reads the logs again.

## Deploy markers

Each deploy and rollback shows between the lines when it started, such as **Deploy started · main a1b2c3d** and who ran it, and how it ended, with its release. They come from the server's own [history](./releases.md#history), so the team's deploys show too, from every machine. With several Servers, they're the history of the one that runs migrations.

A line's time is read from its text, in Laravel's, PHP-FPM's and nginx's own formats. A time without a time zone, as Laravel, PHP-FPM and nginx's error log write it, is read as UTC, the zone of a server left at its default.

## Masked twice

- **On the server**, the values of the app's `.env` secrets become `****`, as in [the deploy log](./deploying.md#the-log), when the Server's user can read `shared/.env`. The values never leave the server, and the masking runs as the Server's user, never as root.
- **In {brand}**, anything else shaped like a secret becomes `[redacted]`: a password in a URL, a bearer token, a `password=` value, a session cookie, a JSON Web Token or a long token.

{brand} also strips colour codes, control characters, and the invisible characters that can make a line read as another. Lines show as plain text.

## What logs never do

- **Write:** the tab never changes, rotates or empties a log.
- **Keep:** lines aren't stored on this computer or the server, and never go into {brand}'s own log.
- **Follow a path you give:** only the logs the project file implies, at their fixed paths.

## What the server needs

- **The app log** is read as the Server's user, who needs to be able to read it. A Server that logs in as root reads no app log: the app's user could point it at any file on the server. Log in as the deploy user.
- **The others** need root or passwordless sudo. Each read runs as one `sudo -n` command; {brand} never asks for a sudo password.

Before reading a log as root, {brand} checks that:

- it's a regular file with one name: not a link, nor linked to another name;
- every folder from `/var/log` down to it belongs to root, and only root can write it, or also the `syslog` group, as Ubuntu's `/var/log` allows;
- the server keeps users from hard-linking files they don't own (`fs.protected_hardlinks`, on by default).

Then no one but root can swap the log for a link to another file, such as `/etc/shadow`, between the check and the read. Otherwise it says **Not read: …**.

## Known limits

- **Times without a zone:** on a server set to another time zone, every log but nginx's access log sits off from the markers by the zone's offset from UTC.
- **A busy log** loses lines past 64 KiB a second on screen. They're still in the file on the server.
