import { describe, expect, it } from 'vitest';

import { parsePostgresUrl } from '../src/url';

describe('parsePostgresUrl', () => {
  it('reads both schemes, user, password, host, port and database', () => {
    for (const scheme of ['postgres', 'postgresql']) {
      const { draft, warnings } = parsePostgresUrl(`${scheme}://ada:s3cret@db.example.com:6543/shop`);
      expect(draft).toMatchObject({
        engine: 'postgres',
        host: 'db.example.com',
        port: 6543,
        database: 'shop',
        user: 'ada',
        secrets: { dbPassword: 's3cret' },
      });
      expect(warnings).toEqual([]);
    }
  });

  it('decodes percent-encoded user, password and database', () => {
    const { draft } = parsePostgresUrl('postgres://us%40er:p%3Aa%2Fss%40@localhost/my%20db');
    expect(draft).toMatchObject({ user: 'us@er', secrets: { dbPassword: 'p:a/ss@' }, database: 'my db' });
  });

  it('uses the default port and leaves missing parts out', () => {
    const { draft } = parsePostgresUrl('postgresql://localhost');
    expect(draft.port).toBe(5432);
    expect(draft.host).toBe('localhost');
    expect(draft.database).toBeUndefined();
    expect(draft.user).toBeUndefined();
    expect(draft.secrets).toBeUndefined();
  });

  it('reads an IPv6 host', () => {
    const { draft } = parsePostgresUrl('postgres://[::1]:5433/db');
    expect(draft).toMatchObject({ host: '::1', port: 5433 });
  });

  it('maps sslmode', () => {
    const modes = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;
    for (const mode of modes) {
      const { draft } = parsePostgresUrl(`postgres://h/db?sslmode=${mode}`);
      expect(draft.ssl).toEqual({ mode, caFile: null, certFile: null, keyFile: null });
    }
    const allow = parsePostgresUrl('postgres://h/db?sslmode=allow');
    expect(allow.draft.ssl?.mode).toBe('prefer');
    expect(allow.warnings).toHaveLength(1);
    const bogus = parsePostgresUrl('postgres://h/db?sslmode=bogus');
    expect(bogus.draft.ssl).toBeUndefined();
    expect(bogus.warnings).toHaveLength(1);
  });

  it('reads search_path and timezone from the options parameter', () => {
    const { draft, warnings } = parsePostgresUrl(
      'postgres://h/db?options=-c%20search_path%3Dapp,public%20-c%20TimeZone%3DUTC%20--work_mem%3D64MB',
    );
    expect(draft.options).toEqual({ search_path: 'app,public', timezone: 'UTC' });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('work_mem');
  });

  it('accepts application_name with a warning, because the app sets its own', () => {
    const { draft, warnings } = parsePostgresUrl('postgres://h/db?application_name=psql');
    expect(draft.options).toBeUndefined();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('application_name');
  });

  it('reads a Unix socket from host=/path, and from a percent-encoded host', () => {
    const query = parsePostgresUrl('postgres:///shop?host=/var/run/postgresql&user=ada');
    expect(query.draft).toMatchObject({ socketPath: '/var/run/postgresql', host: null, database: 'shop' });
    expect(query.draft.user).toBe('ada');
    const encoded = parsePostgresUrl('postgresql://%2Ftmp%2Fpg/shop');
    expect(encoded.draft).toMatchObject({ socketPath: '/tmp/pg', host: null });
  });

  it('lets query parameters set host, port, user, password and dbname', () => {
    const { draft } = parsePostgresUrl('postgres://?host=h&port=7000&user=u&password=p&dbname=d');
    expect(draft).toMatchObject({
      host: 'h',
      port: 7000,
      user: 'u',
      database: 'd',
      secrets: { dbPassword: 'p' },
    });
  });

  it('uses the first host of a multi-host URL and warns', () => {
    const { draft, warnings } = parsePostgresUrl('postgres://u@one:5433,two:5434,three/db');
    expect(draft).toMatchObject({ host: 'one', port: 5433, database: 'db' });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('one');
  });

  it('rejects other schemes and malformed input with INVALID_INPUT, without echoing the password', () => {
    for (const url of ['mysql://u:secretpw@h/db', 'not a url', 'postgres://u:secretpw@h:notaport/db']) {
      let caught: unknown;
      try {
        parsePostgresUrl(url);
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ code: 'INVALID_INPUT' });
      expect(JSON.stringify(caught)).not.toContain('secretpw');
    }
  });
});
