import { describe, expect, it } from 'vitest';

import { parseClickhouseUrl } from '../src/url';

// Plan §2.2 (Q12): clickhouse:// and ch:// URLs. The password goes into the secrets only, settings into
// options.settings, and anything dropped is warned about by name, never by value.

describe('parseClickhouseUrl', () => {
  it('reads the host, port, user, password, database and settings', () => {
    const { draft, warnings } = parseClickhouseUrl('clickhouse://u:p@h:8443/db?max_threads=4');
    expect(draft).toEqual({
      engine: 'clickhouse',
      host: 'h',
      port: 8443,
      user: 'u',
      database: 'db',
      ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
      options: { settings: 'max_threads=4' },
      secrets: { dbPassword: 'p' },
    });
    expect(warnings).toEqual([]);
    expect(JSON.stringify({ ...draft, secrets: undefined })).not.toContain('"p"');
  });

  it('decodes escaped parts, and leaves out what the URL doesn’t give', () => {
    const { draft } = parseClickhouseUrl('ch://us%40er:p%C3%A4ss@[::1]/my%20db');
    expect(draft).toMatchObject({ host: '::1', port: null, user: 'us@er', database: 'my db' });
    expect(draft.secrets).toEqual({ dbPassword: 'päss' });
    const bare = parseClickhouseUrl('ch://h').draft;
    expect(bare).toEqual({
      engine: 'clickhouse',
      host: 'h',
      port: null,
      ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
    });
  });

  it('?secure=false gives TLS mode disable, and secure=true verify-full', () => {
    expect(parseClickhouseUrl('clickhouse://h?secure=false').draft.ssl?.mode).toBe('disable');
    expect(parseClickhouseUrl('clickhouse://h?secure=true').draft.ssl?.mode).toBe('verify-full');
  });

  it('drops owned and badly named settings, each warned by name without its value', () => {
    const { draft, warnings } = parseClickhouseUrl(
      'clickhouse://h?readonly=1&bad-name=s3cr3t&max_threads=4&log_comment=a%3Db',
    );
    expect(draft.options).toEqual({ settings: 'max_threads=4\nlog_comment=a=b' });
    expect(warnings).toHaveLength(2);
    expect(warnings.join(' ')).toContain('readonly');
    expect(warnings.join(' ')).toContain('bad-name');
    expect(warnings.join(' ')).not.toContain('s3cr3t');
    expect(warnings.join(' ')).not.toContain('=1');
  });

  it('counts long or odd parameter names instead of repeating them', () => {
    const { warnings } = parseClickhouseUrl(`clickhouse://h?${'k'.repeat(80)}-x=1&a%20b=2`);
    expect(warnings).toEqual(['2 other URL parameters were ignored.']);
  });

  it('warns about a fragment, and refuses other schemes and URLs without a host', () => {
    expect(parseClickhouseUrl('clickhouse://h/db#x').warnings).toEqual([
      'The fragment in the URL was ignored.',
    ]);
    for (const url of ['https://h', 'http://h', 'postgres://h', 'clickhouse://', 'not a url'])
      expect(() => parseClickhouseUrl(url)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });

  it('refuses a database path with more than one part', () => {
    expect(() => parseClickhouseUrl('clickhouse://h/a/b')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});
