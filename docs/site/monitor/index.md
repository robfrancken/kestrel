# {applet.monitor}

{applet.monitor} ({applet.monitor.descriptor}) is the {brand} applet that keeps an eye on your servers: how they're doing, which services are down, what their logs say, which errors keep coming back, and which security updates are waiting. It works over SSH with the Servers you already saved, and it installs nothing on them. Every feature is free.

Open it from the sidebar on the left of the window, or with <kbd>⌥⌘6</kbd> / <kbd>Ctrl+Alt+6</kbd>. With a [Project](../guide/projects.md) open, it shows only the Servers linked to the Project's environments; with no project, every Server you watch.

::: info Being built
{applet.monitor} is in progress. These pages describe watching a server, and its Security tab: vulnerabilities, end of life, hardening and certificates. Applying updates comes later (see the roadmap).
:::

## What it does

- [Watch a server](./watching.md): pick a saved Server, and {applet.monitor} checks it from then on. It shows what the login can't read, with the exact command that fixes it.
- [Health](./health.md): CPU, memory, disk and load, as numbers and charts over an hour, a day, a week or a month.
- [Services](./services.md): nginx, PHP-FPM, your database, Redis, Supervisor programs and containers, and which ones are down.
- [Logs](./logs.md): every log the server keeps for those services, searchable and live, with secrets taken out before anything is stored.
- [Errors](./errors.md): the error lines grouped, so the same exception a thousand times is one row with a count.
- [Updates](./updates.md): pending updates, security ones first, the kernel, and whether a reboot is waiting.
- [Security](./security.md): known vulnerabilities in the server's packages and your app's dependencies, with how each gets fixed, and the [Dependencies](./dependencies.md) of a Project before you deploy.
- [End of life](./end-of-life.md), [hardening](./hardening.md) and [certificates](./certificates.md): what has stopped getting fixes, how the server is set up, and when its certificates expire.
- [Alerts and notifications](./alerts.md): what {applet.monitor} tells you about, and when it stays quiet.
- [Privacy](./privacy.md): what it reads, what it keeps, and that nothing leaves your computer unless you turn on [vulnerability and end-of-life data](./data.md).
- [Stop watching](./stop-watching.md), and delete what {applet.monitor} kept.

## The overview

The overview lists the Servers you watch, grouped by environment. Each row shows the host, the operating system, CPU, memory, the fullest disk, load, open alerts, waiting updates and one state:

| State                | What it means                                                                                |
| -------------------- | -------------------------------------------------------------------------------------------- |
| **Healthy**          | Checked, and nothing needs you.                                                              |
| **Needs you**        | An alert is open: a reboot, waiting security updates, a new error.                           |
| **Problem**          | A serious alert is open: a service is down, a disk is nearly full.                           |
| **Unreachable**      | The last check couldn't reach the server.                                                    |
| **Sign in needed**   | The server asks for a password or a code, so it's checked only while you're there to answer. |
| **Host key changed** | The server's SSH host key changed. {brand} stopped connecting until you review it.           |

Above the list, a strip shows the most serious alert across your servers, and four numbers: servers watched, open alerts, security updates (with the oldest one's age) and errors today. Under the list, **Needs you** lists the open alerts, newest first.

Click a server to open its page, with the **Health**, **Services**, **Logs**, **Errors**, **Updates** and **Security** tabs. **Check now** at the top checks it again at once.
