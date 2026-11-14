# Alerts and notifications

When something needs you, {applet.monitor} opens an alert, shows it on the server's page and in **Needs you**, and sends a notification: in {brand}'s notification list, and from your system while no {brand} window has focus. Clicking it opens the alert, with what {applet.monitor} found and a button to the tab that helps.

## What it tells you about

| Alert                                          | When                                                                                                | Default                     |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------- |
| **Security updates waiting**                   | a security update has waited more than 3 days                                                       | on, a reminder every 7 days |
| **Reboot needed** or **Kernel update pending** | a newer kernel is installed but not running, the server asks for a reboot, or a kernel update waits | on, a reminder every 7 days |
| **… is down**                                  | a watched service isn't running in 2 checks in a row                                                | on                          |
| **Can't be reached**                           | 3 checks in a row couldn't reach the server                                                         | on                          |
| **Host key changed**                           | the server's SSH host key no longer matches the one you trusted                                     | always on, critical         |
| **… errors in 5 minutes**                      | errors in 5 minutes reach 20, or 3 times the usual 5 minutes of the last day, whichever is more     | on                          |
| **A new error**                                | a new error group from your app or PHP-FPM                                                          | on (other logs off)         |
| **… is 90% full**                              | a disk, or its inodes, is 90% full or more (critical at 98%)                                        | on                          |
| **Memory is low**                              | less than 10% of memory is available in 3 checks in a row                                           | on                          |
| **… signed in from a new address**             | a successful SSH login from an address not seen in 30 days. {brand}'s own logins don't count        | on, information only        |

Settings → Tools → {applet.monitor} switches each one and changes its numbers. A server's page can switch an alert off for that server only.

## When it stays quiet

- **One message at a time.** An alert notifies when it opens, and again only when it gets worse (a higher severity, more packages, more services) or when its reminder is due.
- **It closes by itself** when the cause is gone for 2 checks in a row. For a service that was down, an unreachable server and a host key, you're told it's fine again; the others close quietly.
- **The first check of a server** sends one message, such as "web-1: the first check found 3 things to look at", not one per alert. So does the first read of a log.
- **At most 6 notifications an hour** for each server. The rest fold into one: "4 more alerts on web-1".
- **Snooze…** an alert until a time. It's still checked, and if it's still there when the snooze ends, you're told again.
- **Mute** a server from its ··· menu, until a time or until you unmute it. Its alerts are still opened and shown, marked **Muted**, and nothing is sent.

Notifications say what happened with names and numbers only, such as "web-1 · nginx is down" or "web-1 · Reboot needed for kernel 6.8.0-49". They never hold a log line.
