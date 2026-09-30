import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { composeProblem, isAtLeast, parseComposeVersion } from '../src/compose.js';
import { parseEnvFile, testCredentials, testEnvHome } from '../src/environment.js';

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
  it('uses FREETABLE_TEST_ENV_HOME when set', () => {
    expect(testEnvHome({ FREETABLE_TEST_ENV_HOME: '/tmp/ft-env' })).toBe(path.resolve('/tmp/ft-env'));
  });
  it('defaults to ~/.freetable-test-env', () => {
    expect(testEnvHome({})).toBe(path.join(os.homedir(), '.freetable-test-env'));
  });
});

describe('testCredentials', () => {
  it('reads every credential from test/env/.env', () => {
    expect(testCredentials()).toEqual({
      pgPassword: 'freetable',
      mysqlPassword: 'freetable',
      sshUser: 'ft',
      sshPassword: 'ft-password',
      twoFactorUser: 'ft2fa',
      twoFactorPassword: 'ft2fa-password',
      totpSecret: 'JBSWY3DPEHPK3PXP',
      keyPassphrase: 'ft-passphrase',
    });
  });
});
