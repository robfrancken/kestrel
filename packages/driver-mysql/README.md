# @freetable/driver-mysql

The MySQL and MariaDB driver (spec 02 §7). Runs in the core process; `packages/core/src/drivers/mysql.ts` registers it.

**Status:** WP 0.2 ships the descriptor with real `info`: connection fields, capabilities, default port, URL schemes and file extensions. `parseUrl`, `createDialect`, `connect`, `cancel` and `capabilitiesFor` fail with `UNSUPPORTED` until WP 1.2.

## Public API

`mysqlDescriptor`, `mysqlInfo`, `mariadbDescriptor`, `mariadbInfo`: a `DriverDescriptor` from `@freetable/driver-api`, and its `DriverInfo`.
