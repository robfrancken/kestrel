# End of life

The **End of life** list on a server's [Security](./security.md) tab shows its operating system release and the software it runs, each with how long it will get security fixes:

- the release of Ubuntu, Debian, AlmaLinux or Rocky Linux;
- PHP, Node.js and nginx;
- MySQL, MariaDB, PostgreSQL and Redis.

| Status                  | What it means                                                           |
| ----------------------- | ----------------------------------------------------------------------- |
| **Supported**           | Fixes keep coming.                                                      |
| **Security fixes only** | Active development ended; security fixes go on.                         |
| **Ending soon**         | Support ends within 90 days.                                            |
| **Ended**               | No more fixes. It counts as a high finding.                             |
| **Unknown**             | End-of-life data is off, or the release isn't one endoflife.date lists. |

## Where it came from decides

Take Ubuntu 24.04, which ships nginx 1.24. The nginx project stopped fixing 1.24 in 2024. Ubuntu still fixes its own nginx 1.24, and will for as long as it supports 24.04: it copies each fix back into the version it shipped. That's a **backport**.

So {applet.monitor} asks where each package came from:

- **From the distro:** it follows the operating system release's dates, not the upstream version's. The row says "from the distro: follows the OS release".
- **From Ubuntu's `universe`:** it also follows the release. Fixes there aren't guaranteed without Ubuntu Pro, and the row says so.
- **From anywhere else:** nobody backports for you, so the upstream project's dates apply. That covers a PPA (such as ondrej/php), NodeSource, nginx.org, another vendor's repository, or something built by hand.

An upstream build also shows when it's behind its own latest patch, for example "latest patch 8.3.27; you have 8.3.14". A distro build never does: distros number their fixes their own way.

{applet.monitor} learns where each package came from on the server itself:

- **On Debian and Ubuntu:** from `apt-cache policy`, which still recognises the official archive behind a hosting company's mirror.
- **On AlmaLinux and Rocky Linux:** from the package's vendor.

It reads the versions with the server's update check.

The dates come from endoflife.date, only while end-of-life data is on, and are refreshed weekly: see [Vulnerability and end-of-life data](./data.md). While it's off, the list still shows what runs and where it came from, with no dates.
