# Services

The **Services** tab lists what runs on the server, grouped as **Web**, **Data**, **Workers**, **Containers**, **Timers** and **System**. Each row has the name, the unit or program, its memory, how long it has been in its state, and a badge: **Running**, **Failed**, **Stopped** or **Restarting**.

## What it lists

- **systemd services** {applet.monitor} knows: nginx, Apache, PHP-FPM, MySQL, MariaDB, PostgreSQL, Redis, Memcached, Supervisor, cron, sshd, fail2ban, ufw or firewalld, Docker, unattended-upgrades and {brand}'s own units;
- **every failed unit**, whatever it is;
- **Supervisor programs** such as queue workers, and **Docker containers**, when the login has passwordless sudo;
- **timers**, such as certbot's and backups, with how their last run went.

The other running units fold into one line: "Timers and 14 other units are running · Show all".

## Watched services

A watched service that isn't running in **two checks in a row** is down: {applet.monitor} opens an alert and tells you (see [Alerts](./alerts.md)). When it runs again for two checks, the alert closes and you're told it's back.

To watch a unit {applet.monitor} doesn't list, use **Pin a unit…** and type its name, for example `horizon.service`. A pinned unit is listed even when it's fine.

Click a row for its details and **Show logs**, which opens [Logs](./logs.md) on that service's sources.
