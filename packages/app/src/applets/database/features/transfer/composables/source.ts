import type { ExportFormat, ExportSource, FilterGroup, ObjectRef } from '@suite/contracts';

// Words and names for an export source: the dialog's summary, the default file name and SQL table name.

type T = (key: string, params?: Record<string, unknown>) => string;

export const qualified = (ref: ObjectRef): string => (ref.schema ? `${ref.schema}.${ref.name}` : ref.name);

/** Enabled conditions, counted through nested groups (disabled groups count nothing, spec 02 §2.6). */
export function activeFilters(group: FilterGroup | null): number {
  if (!group?.enabled) return 0;
  return group.items.reduce(
    (sum, item) => sum + (item.type === 'group' ? activeFilters(item) : item.enabled ? 1 : 0),
    0,
  );
}

const QUERY_PREVIEW = 120;

export function describeSource(source: ExportSource, t: T): string[] {
  switch (source.kind) {
    case 'table': {
      const lines = [t('transfer.source.table', { name: qualified(source.ref) })];
      const filters = activeFilters(source.filters);
      if (filters > 0) lines.push(t('transfer.source.filters', { count: filters }));
      if (source.sort.length > 0) {
        const by = source.sort.map((s) => `${s.column} ${s.direction.toUpperCase()}`).join(', ');
        lines.push(t('transfer.source.sort', { by }));
      }
      return lines;
    }
    case 'tables':
      return [
        t('transfer.source.tables', { count: source.refs.length }),
        source.refs.map((ref) => qualified(ref)).join(', '),
      ];
    case 'query': {
      const sql = source.sql.trim();
      return [
        t('transfer.source.query'),
        sql.length > QUERY_PREVIEW ? `${sql.slice(0, QUERY_PREVIEW)}…` : sql,
      ];
    }
    case 'result':
      return [t('transfer.source.result')];
  }
}

export const EXTENSIONS: Record<ExportFormat, string> = {
  csv: 'csv',
  tsv: 'tsv',
  json: 'json',
  ndjson: 'ndjson',
  sql: 'sql',
};

/** The name a single-file export suggests: the table's name, or "export". */
export function baseName(source: ExportSource): string {
  return source.kind === 'table' ? source.ref.name : 'export';
}

export function defaultFileName(source: ExportSource, format: ExportFormat): string {
  return `${baseName(source)}.${EXTENSIONS[format]}`;
}

/** The connection a source reads from, when the source names one. */
export function sourceConnection(source: ExportSource): string | null {
  switch (source.kind) {
    case 'table':
      return source.ref.connectionId;
    case 'tables':
      return source.refs[0]?.connectionId ?? null;
    case 'query':
      return source.connectionId;
    case 'result':
      return null;
  }
}
