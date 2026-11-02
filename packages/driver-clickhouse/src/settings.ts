import { suiteError } from '@suite/contracts';
import { tokenize } from '@suite/sql-tools';

// The settings a ClickHouse connection sends with every request (WP 5.5 plan §2.2, §2.6): the user's own, from the
// connection's `options.settings`, and the ones the driver owns. Every setting travels as a URL parameter, so a name
// the server reads as something else (the user, the password, a query parameter) is refused as one the driver owns.

/** A setting name as ClickHouse writes them; anything else is refused before it reaches a URL. */
export const SETTING_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The settings the driver sets itself (§2.6), the server's reserved HTTP parameters, and the one that would show
 * secrets in SHOW CREATE. Neither the connection's settings, a URL nor SET may name them.
 */
export const DRIVER_SETTINGS: ReadonlySet<string> = new Set([
  'default_format',
  'output_format_json_quote_64bit_integers',
  'output_format_json_quote_decimals',
  'output_format_json_quote_denormals',
  'output_format_json_quote_64bit_floats',
  'output_format_json_named_tuples_as_objects',
  'date_time_output_format',
  'http_write_exception_in_output_format',
  'cancel_http_readonly_queries_on_client_close',
  'max_execution_time',
  'readonly',
  'format_display_secrets_in_show_and_select',
  'session_id',
  'query_id',
  'database',
  'role',
  'wait_end_of_query',
  'send_progress_in_http_headers',
  'enable_http_compression',
  // The rest of the HTTP interface's reserved parameters: credentials, compression and session control.
  'user',
  'password',
  'quota_key',
  'query',
  'compress',
  'decompress',
  'buffer_size',
  'stacktrace',
  'session_timeout',
  'session_check',
  'close_session',
  'client_protocol_version',
]);

/** Owned, compared without case so that no spelling slips through; `param_*` names are query parameters. */
export const isDriverSetting = (name: string): boolean => {
  const lower = name.toLowerCase();
  return DRIVER_SETTINGS.has(lower) || lower.startsWith('param_');
};

const MAX_SETTINGS = 100;
const MAX_BYTES = 64 * 1024;

const invalid = (message: string) =>
  suiteError('INVALID_INPUT', message, { hint: 'Write one setting per line, as name=value.' });

/** `options.settings`: one `name=value` per non-empty line, `#` lines ignored. Errors name the line, never a value. */
export function parseSettings(text: string | undefined): Map<string, string> {
  const settings = new Map<string, string>();
  if (text === undefined || text.trim() === '') return settings;
  if (new TextEncoder().encode(text).byteLength > MAX_BYTES)
    throw invalid('The settings are longer than 64 KB.');
  let count = 0;
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    if (++count > MAX_SETTINGS) throw invalid(`At most ${MAX_SETTINGS} settings can be given.`);
    const equals = line.indexOf('=');
    const name = equals < 0 ? '' : line.slice(0, equals).trim();
    if (!SETTING_NAME.test(name))
      throw invalid(`The setting on line ${index + 1} isn’t written as name=value with a setting’s name.`);
    if (isDriverSetting(name)) throw invalid(`The driver sets ${name} itself.`);
    settings.set(name, line.slice(equals + 1).trim());
  });
  return settings;
}

/** The output settings that change how values are sent, which a query's own SETTINGS clause may not name. */
const isValuesSetting = (name: string): boolean => {
  const lower = name.toLowerCase();
  return (
    lower.startsWith('output_format_json_quote_') ||
    lower === 'output_format_json_named_tuples_as_objects' ||
    lower === 'date_time_output_format'
  );
};

export const valuesSettingsError = () =>
  suiteError(
    'QUERY_ERROR',
    'This query’s SETTINGS change how ClickHouse sends values, so they can’t be shown exactly.',
    {
      hint: 'Remove the output_format_* and date_time_output_format settings.',
    },
  );

const SECRETS_SETTING = 'format_display_secrets_in_show_and_select';

const secretsSettingError = () =>
  suiteError('QUERY_ERROR', 'This query’s SETTINGS would show the secrets ClickHouse hides.', {
    hint: `Remove ${SECRETS_SETTING}.`,
  });

/** The error for a setting a query's own SETTINGS clause may not name, or null. */
const refusalOf = (name: string) => {
  if (isValuesSetting(name)) return valuesSettingsError();
  return name.toLowerCase() === SECRETS_SETTING ? secretsSettingError() : null;
};

/**
 * Refuses a statement whose SETTINGS clause, at any depth, names a setting that changes how values are sent (review of
 * #511, M1): inside a Tuple, a Map or JSON the driver can't tell a changed value from a right one. Nor may it name
 * the setting that shows the secrets SHOW CREATE and SELECT hide (review of #517). Fails closed: any such name after a
 * SETTINGS keyword counts, to the end of the clause's parentheses.
 */
export function assertQuerySettingsAllowed(sql: string): void {
  /** Depths at which a SETTINGS clause is open. */
  const open: number[] = [];
  let depth = 0;
  for (const token of tokenize(sql, 'clickhouse')) {
    if (token.text === '(') depth++;
    else if (token.text === ')') {
      depth--;
      while ((open.at(-1) ?? -1) > depth) open.pop();
    } else if (
      (token.type === 'keyword' || token.type === 'identifier') &&
      token.text.toUpperCase() === 'SETTINGS'
    )
      open.push(depth);
    else if (open.length > 0 && token.type !== 'string') {
      const refusal = refusalOf(token.text.replace(/^[`"](.*)[`"]$/s, '$1'));
      if (refusal) throw refusal;
    }
  }
}
