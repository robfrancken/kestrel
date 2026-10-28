import os from 'node:os';

import type { ConnectParams } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { connectionConfig } from '../src/connect';
import { params, PASSWORD } from './support';

// WP 5.3 plan §2.4 and Review Focus 5: tedious's options for each TLS mode, and what connect refuses before any socket.

const ssl = (mode: ConnectParams['ssl']['mode'], more: Partial<ConnectParams['ssl']> = {}) => ({
  ssl: { mode, ca: null, cert: null, key: null, servername: null, ...more },
});
const optionsOf = (overrides: Partial<ConnectParams>) => connectionConfig(params(overrides)).options ?? {};
const refusal = (overrides: Partial<ConnectParams>) => {
  try {
    connectionConfig(params(overrides));
  } catch (error) {
    return error as { code: string; message: string };
  }
  throw new Error('connectionConfig accepted it');
};

describe('connectionConfig: TLS', () => {
  it('sends unencrypted TDS only to this computer, which a tunnel is', () => {
    for (const host of ['127.0.0.1', '127.0.0.2', '::1', 'localhost', 'LOCALHOST'])
      expect(optionsOf({ host, ...ssl('disable') })).toMatchObject({ encrypt: false });
    for (const servername of [null, 'db.example.test']) {
      const error = refusal({ host: 'db.example.test', ...ssl('disable', { servername }) });
      expect(error).toMatchObject({ code: 'INVALID_INPUT' });
      expect(error.message).toBe(
        "Unencrypted SQL Server connections send the password readable, so they're only for a server on this " +
          'computer or inside an SSH tunnel. Choose a TLS mode.',
      );
    }
    expect(refusal({ host: '128.0.0.1', ...ssl('disable') })).toMatchObject({ code: 'INVALID_INPUT' });
    expect(refusal({ host: '127.0.0.1.example.test', ...ssl('disable') })).toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('encrypts without checking the certificate for prefer and require', () => {
    for (const mode of ['prefer', 'require'] as const) {
      const options = optionsOf(ssl(mode));
      expect(options).toMatchObject({ encrypt: true, trustServerCertificate: true });
      expect(options.cryptoCredentialsDetails).toBeUndefined();
    }
  });

  it('checks the chain and the host name for verify-ca and verify-full', () => {
    for (const mode of ['verify-ca', 'verify-full'] as const) {
      expect(optionsOf(ssl(mode))).toMatchObject({
        encrypt: true,
        trustServerCertificate: false,
        serverName: 'db.example.test',
        cryptoCredentialsDetails: { minVersion: 'TLSv1.2' },
      });
    }
    const tunnelled = optionsOf({
      host: '127.0.0.1',
      ...ssl('verify-full', { ca: 'CA PEM', servername: 'db.example.test' }),
    });
    expect(tunnelled).toMatchObject({
      serverName: 'db.example.test',
      cryptoCredentialsDetails: { ca: 'CA PEM', minVersion: 'TLSv1.2' },
    });
  });

  it('uses TDS 8.0 for strict encryption, only with a verify mode', () => {
    expect(optionsOf({ ...ssl('verify-full'), options: { strictEncryption: 'true' } })).toMatchObject({
      encrypt: 'strict',
      trustServerCertificate: false,
    });
    for (const mode of ['require', 'prefer', 'disable'] as const) {
      const error = refusal({ host: '127.0.0.1', ...ssl(mode), options: { strictEncryption: 'true' } });
      expect(error).toMatchObject({
        code: 'INVALID_INPUT',
        message: 'Strict encryption checks the certificate: choose verify-ca or verify-full.',
      });
    }
    expect(optionsOf({ ...ssl('require'), options: { strictEncryption: 'false' } })).toMatchObject({
      encrypt: true,
    });
  });

  it('refuses a client certificate', () => {
    for (const files of [{ cert: 'CERT' }, { key: 'KEY' }])
      expect(refusal(ssl('verify-full', files))).toMatchObject({
        code: 'UNSUPPORTED',
        message: "SQL Server doesn't sign in with client certificates. Remove the certificate and key files.",
      });
  });
});

describe('connectionConfig: the login', () => {
  it('signs in with a SQL login, and the password only there', () => {
    const config = connectionConfig(params());
    expect(config.authentication).toEqual({
      type: 'default',
      options: { userName: 'suite', password: PASSWORD },
    });
    const { authentication, ...rest } = config;
    expect(authentication).toBeDefined();
    expect(JSON.stringify(rest)).not.toContain(PASSWORD);
  });

  it("names the app, never this computer's host name", () => {
    const options = optionsOf({});
    expect(options).toMatchObject({ appName: 'suite-test', workstationId: 'suite-test' });
    expect(JSON.stringify(options)).not.toContain(os.hostname());
  });

  it('always sets the port, so tedious never asks SQL Server Browser over UDP', () => {
    expect(optionsOf({ port: null }).port).toBe(1433);
    expect(optionsOf({ port: 14330 }).port).toBe(14330);
    expect(optionsOf({}).instanceName).toBeUndefined();
  });

  it('leaves the statement timeout and retries to the driver and the core', () => {
    expect(optionsOf({ statementTimeoutMs: 2000, connectTimeoutMs: 7000 })).toMatchObject({
      connectTimeout: 7000,
      requestTimeout: 0,
      cancelTimeout: 5000,
      maxRetriesOnTransientErrors: 0,
      useUTC: true,
      useColumnNames: false,
      rowCollectionOnRequestCompletion: false,
      abortTransactionOnError: false,
    });
  });

  it('refuses a named instance in the host, and a Windows login', () => {
    expect(refusal({ host: 'db\\SQLEXPRESS' })).toMatchObject({
      code: 'INVALID_INPUT',
      message:
        "Named instances are reached by their port. Enter the instance's port; SQL Server Configuration Manager " +
        'shows it.',
    });
    expect(refusal({ user: 'CORP\\ada' })).toMatchObject({
      code: 'UNSUPPORTED',
      message: "Windows logins aren't supported yet: use a SQL Server login.",
    });
  });
});
