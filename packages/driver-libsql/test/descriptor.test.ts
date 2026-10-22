import { DriverInfoSchema } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { libsqlDescriptor, libsqlInfo } from '../src';
import { endpointOf } from '../src/endpoint';
import { parseLibsqlUrl } from '../src/url';

// WP 5.7 plan §2.3: the connection's fields, its URLs, and the one base URL every request goes to.

const https = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: 'db.example.test',
  port: 443,
  socketPath: null,
  user: null,
  password: null,
  database: null,
  file: null,
  ssl: { mode: 'verify-full', ca: null, cert: null, key: null, servername: 'db.example.test' },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 1000,
  statementTimeoutMs: null,
  ...overrides,
});
const plain = (host: string, overrides: Partial<ConnectParams> = {}): ConnectParams =>
  https({
    host,
    port: 8080,
    ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
    ...overrides,
  });

describe('libsqlInfo', () => {
  it('is valid driver info, with a host, a port, an auth token and a namespace', () => {
    expect(DriverInfoSchema.parse(libsqlInfo)).toEqual(libsqlInfo);
    expect(libsqlInfo.fields.map((f) => f.key)).toEqual(['host', 'port', 'password', 'database']);
    expect(libsqlInfo.fields.find((f) => f.key === 'password')?.label).toBe('Auth token');
    expect(libsqlInfo.fields.find((f) => f.key === 'database')).toMatchObject({
      label: 'Namespace',
      group: 'advanced',
    });
    expect(libsqlInfo).toMatchObject({
      engine: 'libsql',
      defaultPort: 443,
      urlSchemes: ['libsql'],
      fileExtensions: [],
    });
    expect(libsqlInfo.capabilities).toMatchObject({
      backup: null,
      features: ['explainPlan'],
      returning: 'full',
    });
  });

  it('writes SQLite’s SQL', () => {
    expect(libsqlDescriptor.createDialect(null)).toMatchObject({
      engine: 'libsql',
      sqlToolsDialect: 'sqlite',
    });
  });
});

describe('parseLibsqlUrl', () => {
  it('reads a Turso URL', () => {
    expect(parseLibsqlUrl('libsql://mydb-myorg.turso.io')).toEqual({
      draft: {
        engine: 'libsql',
        host: 'mydb-myorg.turso.io',
        port: null,
        ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
      },
      warnings: [],
    });
    expect(parseLibsqlUrl('libsql://h:8443').draft).toMatchObject({ host: 'h', port: 8443 });
  });

  it('takes ?tls=0 as plain HTTP, which needs a port', () => {
    expect(parseLibsqlUrl('libsql://127.0.0.1:8080?tls=0').draft).toMatchObject({
      host: '127.0.0.1',
      port: 8080,
      ssl: { mode: 'disable' },
    });
    expect(() => parseLibsqlUrl('libsql://h?tls=0')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('puts ?authToken= in the draft’s secrets only', () => {
    const { draft } = parseLibsqlUrl('libsql://h?authToken=t0k');
    expect(draft.secrets).toEqual({ dbPassword: 't0k' });
    expect(JSON.stringify({ ...draft, secrets: undefined })).not.toContain('t0k');
  });

  it('drops user info, a path, a fragment and unknown keys, with a warning each', () => {
    const { draft, warnings } = parseLibsqlUrl('libsql://u:p@h/x?y=1#f');
    expect(draft).toMatchObject({ host: 'h' });
    expect(JSON.stringify(draft)).not.toMatch(/"u"|"p"|\/x|y=1|#f/);
    expect(warnings).toHaveLength(4);
  });

  it('never repeats an ignored parameter that could be a token: it names short plain keys only', () => {
    const jwt = 'eyJhbGciOiJFZERTQSJ9.eyJhIjoicnciLCJpYXQiOjE3fQ.c2lnbmF0dXJlLXNpZ25hdHVyZQ';
    const { draft, warnings } = parseLibsqlUrl(`libsql://h?${jwt}&mode=rw&${'k'.repeat(40)}=1`);
    expect(JSON.stringify({ draft, warnings })).not.toContain(jwt);
    expect(warnings.join(' ')).not.toContain('k'.repeat(40));
    expect(warnings).toContain('The URL parameter “mode” was ignored.');
    expect(warnings).toContain('2 other URL parameters were ignored.');
    expect(parseLibsqlUrl(`libsql://h?${jwt}`).warnings).toEqual(['1 other URL parameter was ignored.']);
  });

  it('refuses another scheme', () => {
    expect(() => parseLibsqlUrl('https://h')).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});

describe('endpointOf', () => {
  it('is https to the host and port, with no path, query or credentials', () => {
    expect(endpointOf(https()).baseUrl.href).toBe('https://db.example.test/');
    expect(endpointOf(https({ port: 8443 })).baseUrl.href).toBe('https://db.example.test:8443/');
    expect(
      endpointOf(
        https({
          host: '::1',
          port: 8443,
          ssl: { mode: 'require', ca: null, cert: null, key: null, servername: '::1' },
        }),
      ).baseUrl.href,
    ).toBe('https://[::1]:8443/');
    for (const host of ['h/evil', 'h@x', 'h?x', 'h#x', 'h\\x', 'a b', '']) {
      expect(() => endpointOf(https({ host }))).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    }
  });

  it('allows plain HTTP only to this computer or through a tunnel, and with a port', () => {
    expect(endpointOf(plain('127.0.0.1')).baseUrl.href).toBe('http://127.0.0.1:8080/');
    expect(endpointOf(plain('localhost')).baseUrl.href).toBe('http://localhost:8080/');
    expect(() => endpointOf(plain('db.example.test'))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => endpointOf(plain('127.0.0.1', { port: null }))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('refuses HTTPS through an SSH tunnel, and TLS files', () => {
    const tunnelled = https({
      host: '127.0.0.1',
      port: 40001,
      ssl: { mode: 'verify-full', ca: null, cert: null, key: null, servername: 'db.example.test' },
    });
    expect(() => endpointOf(tunnelled)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
    expect(() =>
      endpointOf(
        https({ ssl: { mode: 'verify-ca', ca: 'CA', cert: null, key: null, servername: 'db.example.test' } }),
      ),
    ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });

  it('takes the namespace from the database field, checked', () => {
    expect(endpointOf(https({ database: 'ft_2610231542abcd_conformance' })).namespace).toBe(
      'ft_2610231542abcd_conformance',
    );
    expect(endpointOf(https()).namespace).toBeNull();
    expect(() => endpointOf(https({ database: 'a b' }))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});
