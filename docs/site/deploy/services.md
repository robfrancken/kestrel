# Services

The [Server page](./servers.md)'s **Services** tab installs and runs the databases and caches your app uses on the same server: **MySQL**, **MariaDB**, **PostgreSQL** and **Redis**. Each shows its version and whether it's running, or **Not installed**, with what its state allows: **Install**, **Start**, **Stop**, **Restart** or **Remove**. Each is a change set you review and apply (see [Review changes](./servers.md#review-changes)).

<DocsScreenshot name="deploy-services" alt="The Services tab of shop-staging: MySQL 8.0.39 running with Restart, Stop and Remove, MariaDB and PostgreSQL Not installed with Install, and Redis 7.0.15 running" caption="The Server page: Services" light-only />

- **Install** installs the package from Ubuntu's own archive (`mysql-server`, `mariadb-server`, `postgresql` or `redis-server`) and starts it. It listens on the server itself only, as Ubuntu sets it up, and root reaches it through its local socket: {brand} makes no password. Create your app's database and user yourself, then add a [connection](../database/index.md) to it through the server.
- **Start**, **Stop** and **Restart** run `systemctl` for the service.
- **Remove** removes the package and keeps its data on the server: the change set warns **Removing the service keeps its data on the server.**

On [the safety ladder](../guide/safety.md), installing is **Provision**, starting, stopping and restarting are **Run code**, and removing is **Destructive**, for the Server's own environment.
