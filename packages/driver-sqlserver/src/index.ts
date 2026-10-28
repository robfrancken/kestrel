// @suite/driver-sqlserver: the SQL Server driver (WP 5.3), on tedious. PR 4 adds the dialect, introspection, plans and
// the descriptor; WP 5.3 PR 6 registers it in the core.
export { sqlserverInfo } from './descriptor';
export { parseSqlserverUrl } from './url';
