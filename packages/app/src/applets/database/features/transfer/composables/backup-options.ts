import type { BackupOptions, EngineId, RestoreOptions } from '@suite/contracts';

// Backup and restore option defaults, and the small conversions the dialogs need.

export function defaultBackupOptions(): BackupOptions {
  return {
    format: 'plain',
    schemaOnly: false,
    dataOnly: false,
    includeTables: [],
    excludeTables: [],
    noOwner: false,
    noPrivileges: false,
    singleTransaction: true,
    routines: true,
    triggers: true,
    events: false,
    extraArgs: [],
  };
}

export function defaultRestoreOptions(): RestoreOptions {
  return { clean: false, createDatabase: false, stopOnError: true, extraArgs: [] };
}

/** "a, b ,c" → ['a', 'b', 'c']. */
export function tableList(text: string): string[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

export function backupExtension(engine: EngineId | null, format: BackupOptions['format']): string {
  if (engine === 'sqlite') return 'sqlite';
  return engine === 'postgres' && format === 'custom' ? 'dump' : 'sql';
}

/** A plain SQL dump, which psql, mysql or the SQL-file runner can run; anything else is a custom archive. */
export const isPlainSql = (path: string): boolean => /\.sql$/i.test(path.trim());
