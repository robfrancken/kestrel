# @freetable/driver-sqlite

The SQLite driver (spec 02 §7). Runs in the core process; `packages/core/src/drivers/sqlite.ts` registers it.

**Status:** WP 0.2 ships the descriptor with real `info`: connection fields, capabilities, default port, URL schemes and file extensions. `parseUrl`, `createDialect`, `connect`, `cancel` and `capabilitiesFor` fail with `UNSUPPORTED` until WP 1.3.

## Public API

`sqliteDescriptor`, `sqliteInfo`: a `DriverDescriptor` from `@freetable/driver-api`, and its `DriverInfo`.
