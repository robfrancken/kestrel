# @freetable/driver-postgres

The PostgreSQL driver (spec 02 §7). Runs in the core process; `packages/core/src/drivers/postgres.ts` registers it.

**Status:** WP 0.2 ships the descriptor with real `info`: connection fields, capabilities, default port, URL schemes and file extensions. `parseUrl`, `createDialect`, `connect`, `cancel` and `capabilitiesFor` fail with `UNSUPPORTED` until WP 1.1.

## Public API

`postgresDescriptor`, `postgresInfo`: a `DriverDescriptor` from `@freetable/driver-api`, and its `DriverInfo`.
