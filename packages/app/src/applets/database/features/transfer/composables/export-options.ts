import type { ExportFormat, ExportOptions } from '@suite/contracts';

// The export dialog's option state per format, and the ExportOptions each format sends (only its own keys).

export interface DelimitedState {
  delimiter: string;
  quote: string;
  escape: string;
  header: boolean;
  nullText: string;
  lineEnding: 'lf' | 'crlf';
  bom: boolean;
}

export interface JsonState {
  pretty: boolean;
}

export interface SqlState {
  rowsPerInsert: number;
  includeCreate: boolean;
  tableName: string;
}

export interface ExportState {
  delimited: DelimitedState;
  json: JsonState;
  sql: SqlState;
}

export const FORMATS: readonly ExportFormat[] = ['csv', 'tsv', 'json', 'ndjson', 'sql'];
export const DELIMITERS = [',', ';', '\t', '|'] as const;

export function defaultState(tableName: string): ExportState {
  return {
    delimited: {
      delimiter: ',',
      quote: '"',
      escape: '"',
      header: true,
      nullText: '',
      lineEnding: 'lf',
      bom: false,
    },
    json: { pretty: false },
    sql: { rowsPerInsert: 100, includeCreate: false, tableName },
  };
}

export function optionsFor(format: ExportFormat, state: ExportState): ExportOptions {
  switch (format) {
    case 'csv':
    case 'tsv':
      return { ...state.delimited };
    case 'json':
      return { pretty: state.json.pretty };
    case 'ndjson':
      return {};
    case 'sql':
      return {
        sqlRowsPerInsert: state.sql.rowsPerInsert,
        sqlIncludeCreate: state.sql.includeCreate,
        ...(state.sql.tableName.trim() ? { sqlTableName: state.sql.tableName.trim() } : {}),
      };
  }
}
