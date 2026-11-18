import { SettingsSchema } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { effectiveLevel } from '#core/runtime/levels';
import { buildConnectParams } from '#core/runtime/params';
import { connectionConfig } from './fakes';

const settings = SettingsSchema.parse({});
const files: Record<string, string> = { '/tls/ca.pem': 'CA', '/tls/cert.pem': 'CERT', '/tls/key.pem': 'KEY' };
const readFile = (path: string): Promise<string> =>
  path in files ? Promise.resolve(files[path] as string) : Promise.reject(new Error(`ENOENT: ${path}`));

const base = { password: 'pw', endpoint: null, readOnly: false, settings, applicationName: 'App', readFile };

describe('buildConnectParams', () => {
  it('copies the connection fields, timeouts from settings and the application name', async () => {
    const params = await buildConnectParams(connectionConfig({ options: { a: 'b' } }), {
      ...base,
      settings: { ...settings, 'connections.connectTimeoutSeconds': 7, 'query.statementTimeoutSeconds': 3 },
    });
    expect(params).toEqual({
      host: 'db.internal',
      port: 5432,
      socketPath: null,
      user: 'alice',
      password: 'pw',
      database: 'postgres',
      file: null,
      ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
      options: { a: 'b' },
      readOnly: false,
      applicationName: 'App',
      connectTimeoutMs: 7000,
      statementTimeoutMs: 3000,
    });
  });

  it('has no statement timeout when the setting is 0', async () => {
    expect((await buildConnectParams(connectionConfig(), base)).statementTimeoutMs).toBeNull();
  });

  it('loads the TLS files and names the server', async () => {
    const config = connectionConfig({
      ssl: { mode: 'verify-full', caFile: '/tls/ca.pem', certFile: '/tls/cert.pem', keyFile: '/tls/key.pem' },
    });
    expect((await buildConnectParams(config, base)).ssl).toEqual({
      mode: 'verify-full',
      ca: 'CA',
      cert: 'CERT',
      key: 'KEY',
      servername: 'db.internal',
    });
  });

  it('fails with IO_ERROR naming a TLS file it cannot read', async () => {
    const config = connectionConfig({
      ssl: { mode: 'require', caFile: '/tls/missing.pem', certFile: null, keyFile: null },
    });
    await expect(buildConnectParams(config, base)).rejects.toMatchObject({ code: 'IO_ERROR' });
    await expect(buildConnectParams(config, base)).rejects.toThrow('/tls/missing.pem');
  });

  it('points host and port at the tunnel’s local endpoint, keeping the real host for TLS', async () => {
    const config = connectionConfig({
      ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null },
    });
    const params = await buildConnectParams(config, {
      ...base,
      endpoint: { host: '127.0.0.1', port: 40001 },
    });
    expect(params).toMatchObject({
      host: '127.0.0.1',
      port: 40001,
      socketPath: null,
      ssl: { servername: 'db.internal' },
    });
  });

  it('sets readOnly when asked', async () => {
    expect((await buildConnectParams(connectionConfig(), { ...base, readOnly: true })).readOnly).toBe(true);
  });

  it('hands on the egress gate’s fetch when given one (WP 5.7), and none otherwise', async () => {
    const fetch = (): Promise<Response> => Promise.resolve(new Response(null, { status: 204 }));
    expect((await buildConnectParams(connectionConfig(), { ...base, fetch })).fetch).toBe(fetch);
    expect(await buildConnectParams(connectionConfig(), base)).not.toHaveProperty('fetch');
  });
});

describe('effectiveLevel', () => {
  it('uses the connection’s own level', () => {
    expect(effectiveLevel(connectionConfig({ safeMode: 'readOnly' }), settings)).toEqual({
      level: 'readOnly',
      source: 'connection',
    });
  });

  it('falls back to the environment default from settings', () => {
    expect(effectiveLevel(connectionConfig({ environment: 'production' }), settings)).toEqual({
      level: 'confirmWrites',
      source: 'environmentDefault',
    });
    const custom = {
      ...settings,
      'safety.defaultLevels': { ...settings['safety.defaultLevels'], development: 'readOnly' as const },
    };
    expect(effectiveLevel(connectionConfig(), custom).level).toBe('readOnly');
  });
});
