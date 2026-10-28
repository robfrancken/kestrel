import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { startServices } from '../scripts/up.mjs';
import { composeProblem, isAtLeast, parseComposeVersion } from '../src/compose.js';
import { MSSQL, parseEnvFile, testCredentials, testEnvHome } from '../src/environment.js';

describe('parseComposeVersion', () => {
  it.each([
    ['Docker Compose version v2.10.2', [2, 10, 2]],
    ['Docker Compose version 2.29.1-desktop.1', [2, 29, 1]],
    ['nonsense', null],
  ])('%j', (output, expected) => {
    expect(parseComposeVersion(output)).toEqual(expected);
  });
});

describe('isAtLeast', () => {
  it('compares versions part by part', () => {
    expect(isAtLeast([2, 10, 0], [2, 10, 0])).toBe(true);
    expect(isAtLeast([2, 9, 9], [2, 10, 0])).toBe(false);
    expect(isAtLeast([3, 0, 0], [2, 10, 0])).toBe(true);
  });
});

describe('composeProblem', () => {
  it('explains a missing docker binary', () => {
    expect(composeProblem({ status: null, stdout: '', error: new Error('ENOENT') })).toMatch(/not installed/);
  });
  it('explains a missing compose plugin', () => {
    expect(composeProblem({ status: 1, stdout: '' })).toMatch(/Compose v2 is not available/);
  });
  it('rejects Compose older than 2.10.0', () => {
    expect(composeProblem({ status: 0, stdout: 'Docker Compose version v2.9.0' })).toMatch(/too old/);
  });
  it('accepts a recent Compose', () => {
    expect(composeProblem({ status: 0, stdout: 'Docker Compose version v2.10.2' })).toBeNull();
  });
});

describe('parseEnvFile', () => {
  it('reads KEY=VALUE lines and skips comments and blanks', () => {
    expect(parseEnvFile('# comment\n\nA=1\r\nB = two words \nbroken\n=x\n')).toEqual({
      A: '1',
      B: 'two words',
    });
  });
});

describe('testEnvHome (shared by every worktree)', () => {
  it('uses SUITE_TEST_ENV_HOME when set', () => {
    expect(testEnvHome({ SUITE_TEST_ENV_HOME: '/tmp/suite-env' })).toBe(path.resolve('/tmp/suite-env'));
  });
  it('defaults to ~/.suite-test-env', () => {
    expect(testEnvHome({})).toBe(path.join(os.homedir(), '.suite-test-env'));
  });
});

describe('startServices (WP 5.3: SQL Server in its own profile)', () => {
  const quiet = () => {};
  /** @param {(args: string[]) => number} status */
  const runner = (status) => {
    /** @type {string[][]} */
    const calls = [];
    const run = (/** @type {string[]} */ args) => {
      calls.push(args);
      return { status: status(args) };
    };
    return { calls, run };
  };
  const DEFAULT_UP = ['up', '-d', '--build', '--wait'];
  const MSSQL_UP = ['--profile', MSSQL.profile, 'up', '-d', '--wait', MSSQL.service];

  it('starts the default services and waits for them, then starts SQL Server and waits for it apart', () => {
    const { calls, run } = runner(() => 0);
    expect(startServices(run, quiet)).toBeNull();
    expect(calls).toEqual([DEFAULT_UP, MSSQL_UP]);
  });

  it("reports a SQL Server that doesn't become healthy, without failing the others", () => {
    const { calls, run } = runner((args) => (args.includes(MSSQL.profile) ? 1 : 0));
    expect(startServices(run, quiet)).toMatch(/mssql2022/);
    expect(calls).toEqual([DEFAULT_UP, MSSQL_UP]);
  });

  it('fails when the default services fail, before starting SQL Server', () => {
    const { calls, run } = runner(() => 1);
    expect(() => startServices(run, quiet)).toThrow(/docker compose up/);
    expect(calls).toEqual([DEFAULT_UP]);
  });
});

describe('testCredentials', () => {
  it('reads every credential from test/env/.env', () => {
    const { mssqlPassword, ...others } = testCredentials();
    // SQL Server refuses to start with a password outside its policy: 8 or more characters, from three of the four
    // classes (upper case, lower case, digits, symbols).
    expect(mssqlPassword.length).toBeGreaterThanOrEqual(8);
    expect(
      [/[A-Z]/, /[a-z]/, /\d/, /[^A-Za-z\d]/].filter((kind) => kind.test(mssqlPassword)).length,
    ).toBeGreaterThanOrEqual(3);
    expect(others).toEqual({
      pgPassword: 'suite',
      mysqlPassword: 'suite',
      sshUser: 'suite',
      sshPassword: 'suite-password',
      twoFactorUser: 'suite2fa',
      twoFactorPassword: 'suite2fa-password',
      totpSecret: 'JBSWY3DPEHPK3PXP',
      keyPassphrase: 'suite-passphrase',
    });
  });
});
