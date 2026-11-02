import { describe, expect, it } from 'vitest';

import { DRIVER_SETTINGS, isDriverSetting, parseSettings } from '../src/settings';

// Plan §2.2: the connection's own settings, `name=value` lines sent with every request, and the ones the driver owns.

const error = (text: string) => {
  try {
    parseSettings(text);
  } catch (e) {
    return e as { code: string; message: string };
  }
  throw new Error('expected an error');
};

describe('parseSettings', () => {
  it('reads one name=value per line, skipping empty lines and # lines', () => {
    expect(parseSettings(undefined)).toEqual(new Map());
    expect(parseSettings('')).toEqual(new Map());
    expect([
      ...parseSettings('max_threads=4\n\n# a comment\r\n  log_comment = a = b  \nmax_threads=8'),
    ]).toEqual([
      ['max_threads', '8'],
      ['log_comment', 'a = b'],
    ]);
  });

  it('refuses a bad name with its line number, never its value', () => {
    const bad = error('max_threads=4\nbad-name=secret-value');
    expect(bad).toMatchObject({ code: 'INVALID_INPUT' });
    expect(bad.message).toContain('line 2');
    expect(bad.message).not.toContain('secret-value');
    expect(error('just text').message).toContain('line 1');
    expect(error('=1').code).toBe('INVALID_INPUT');
  });

  it('refuses a setting the driver owns', () => {
    expect(error('default_format=CSV')).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'The driver sets default_format itself.',
    });
    for (const name of [
      'readonly',
      'Readonly',
      'output_format_json_quote_decimals',
      'password',
      'param_p1',
      'database',
    ])
      expect(error(`${name}=1`).code).toBe('INVALID_INPUT');
  });

  it('takes at most 100 settings and 64 KB', () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `s${i}=1`).join('\n');
    expect(parseSettings(lines(100)).size).toBe(100);
    expect(error(lines(101)).code).toBe('INVALID_INPUT');
    expect(error(`a=${'x'.repeat(64 * 1024)}`).code).toBe('INVALID_INPUT');
  });
});

describe('DRIVER_SETTINGS', () => {
  it('holds the value and format settings, the session and identity parameters, and secret display', () => {
    for (const name of [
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
    ])
      expect(DRIVER_SETTINGS.has(name)).toBe(true);
    expect(isDriverSetting('PARAM_x')).toBe(true);
    expect(isDriverSetting('max_threads')).toBe(false);
  });
});
