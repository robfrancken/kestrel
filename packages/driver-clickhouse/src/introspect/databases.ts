import type { IntrospectOptions } from '@suite/driver-api';

import { text, type Catalog } from './run';

// The databases (plan §2.14): `system` is listed, because ClickHouse users read it; INFORMATION_SCHEMA isn't.

const SQL =
  "SELECT name FROM system.databases WHERE name NOT IN ('INFORMATION_SCHEMA', 'information_schema') ORDER BY name";

export async function databasesOf(catalog: Catalog, opts?: IntrospectOptions): Promise<string[]> {
  return (await catalog(SQL, {}, opts)).map((row) => text(row.name));
}
