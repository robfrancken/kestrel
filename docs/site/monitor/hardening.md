# Hardening

The **Hardening** list on a server's [Security](./security.md) tab checks how the server is set up. Each finding has a severity and a fix:

- **Fix in {applet.deploy}** opens {applet.deploy}'s [Provisioning](../deploy/provisioning.md) with that module set, for you to review and apply there.
- **How to fix** says what to change by hand.

The checks run with the server's update check. A check stays open until a later check finds it fixed; fixed ones are kept for 90 days.

| Check                          | Finds                                                                         | Severity                                                                                                    | Fix                                      |
| ------------------------------ | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| **SSH password login**         | SSH takes passwords                                                           | high                                                                                                        | {applet.deploy}'s SSH settings           |
| **Root login over SSH**        | root can log in over SSH                                                      | high; information when root can log in with a key only                                                      | {applet.deploy}'s SSH settings           |
| **Firewall**                   | ufw is off, and no other firewall has rules                                   | high                                                                                                        | {applet.deploy}'s firewall settings      |
| **Ports open to everyone**     | a service listening on every address, other than SSH and nginx's 80 and 443   | high for a database, cache, search or queue port; medium otherwise; information when the firewall blocks it | the firewall, or `monitor.expectedPorts` |
| **fail2ban**                   | fail2ban isn't running                                                        | medium while SSH takes passwords, low otherwise                                                             | {applet.deploy}'s provisioning           |
| **Automatic security updates** | unattended upgrades are off                                                   | medium                                                                                                      | {applet.deploy}'s provisioning           |
| **Passwordless sudo**          | a user other than the login and root has sudo without a password              | information                                                                                                 | check `/etc/sudoers.d`                   |
| **Clock sync**                 | the clock isn't synchronised                                                  | low                                                                                                         | {applet.deploy}'s provisioning           |
| **Debug mode in production**   | an app's `APP_DEBUG` is on while `APP_ENV` isn't `local` or `testing`         | high                                                                                                        | how-to, and **Open environment**         |
| **The app's .env permissions** | everyone on the server can read an app's `.env`                               | medium                                                                                                      | `chmod 640` the `.env`                   |
| **The .git folder**            | nginx serves an app's `.git` folder                                           | high                                                                                                        | point nginx's root at `public`           |
| **PHP's display_errors**       | PHP-FPM shows errors to visitors, on a server whose environment is production | medium                                                                                                      | `display_errors = Off`                   |
| **TLS protocols**              | nginx serves a site over TLS 1.0 or 1.1                                       | low                                                                                                         | list only TLSv1.2 and TLSv1.3            |

## Ports you mean to open

A port listed in the [project file](../guide/projects.md#the-project-file)'s `monitor.expectedPorts` never raises **Ports open to everyone**:

```json
{ "monitor": { "expectedPorts": [9000] } }
```

## Your app's `.env` stays on the server

The debug-mode check runs on the server. It sends back two facts: `APP_ENV`, but only when it's `production`, `staging`, `local` or `testing`, and whether `APP_DEBUG` is on. No value from the `.env` ever reaches {brand}. The `.env` is read as the server login, never as root.

## Not checked

Some checks need root:

- SSH's settings;
- the firewall;
- whether sudo asks other users for a password.

Through a login without passwordless sudo, the list says **Not checked without root or the read helper**, with the checks it couldn't run. A check that wasn't run is never counted as passed.

To run every check, watch the server with a login that has passwordless sudo: see [Watch a server](./watching.md).
