import type { SqlDialect as DriverDialect } from '@freetable/driver-api';
import type { SqlDialect as SqlToolsDialect } from '@freetable/sql-tools';
import { describe, expectTypeOf, it } from 'vitest';

// driver-api may not import sql-tools (spec 01 §3.1), so it re-declares SqlDialect; the core may import both.
describe('SqlDialect', () => {
  it('is the same union in driver-api and sql-tools', () => {
    expectTypeOf<DriverDialect>().toEqualTypeOf<SqlToolsDialect>();
  });
});
