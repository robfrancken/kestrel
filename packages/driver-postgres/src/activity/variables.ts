import type { ServerVariable } from '@suite/contracts';

import type { Catalog } from '../introspect/catalog';

// DriverDescriptor.serverVariables on Postgres (WP 5.10 plan §2.2). `variables`: pg_settings, each value as SHOW
// prints it (with its unit), where it came from, and whether it waits for a restart; pg_settings already leaves out
// what the account may not read. `status`: the current database's counters from pg_stat_database, as name and value.

const VARIABLES_SQL = `SELECT name, current_setting(name) AS value, source, pending_restart, short_desc AS description
FROM pg_settings ORDER BY name`;

const STATUS_SQL = `SELECT f.key AS name, f.value
FROM pg_stat_database d, json_each_text(row_to_json(d)) f
WHERE d.datname = current_database() AND f.key NOT IN ('datid', 'datname') AND f.value IS NOT NULL
ORDER BY f.key`;

interface SettingRow {
  name: string;
  value: string;
  source: string | null;
  pending_restart: boolean | null;
  description: string | null;
}

export async function serverVariables(
  catalog: Catalog,
  kind: 'variables' | 'status',
): Promise<ServerVariable[]> {
  if (kind === 'status')
    return (await catalog.rows<{ name: string; value: string }>(STATUS_SQL)).map(({ name, value }) => ({
      name,
      value,
      source: null,
      pendingRestart: null,
      description: null,
    }));
  return (await catalog.rows<SettingRow>(VARIABLES_SQL)).map((row) => ({
    name: row.name,
    value: row.value,
    source: row.source,
    pendingRestart: row.pending_restart,
    description: row.description,
  }));
}
