import { describe, expect, it } from 'vitest';

import {
  AccountAuthFailedDataSchema,
  AccountRequiredDataSchema,
  CLOUD_TOOLS,
  ConnectionErrorDataSchema,
  EgressDeniedDataSchema,
  PreviewRequiredDataSchema,
  RateLimitedDataSchema,
  RemoteForbiddenDataSchema,
  ReviewStaleDataSchema,
  SUITE_ERROR_CODES,
  ServerInUseDataSchema,
  ThemeExistsDataSchema,
  ThemeInvalidDataSchema,
  TOOL_IDS,
  ToolNotFoundDataSchema,
  SuiteErrorException,
  SuiteErrorSchema,
  suiteError,
  isSuiteError,
  toSuiteError,
  toPlainSuiteError,
  endpointData,
  toolData,
} from '../index';

describe('SuiteError helpers (spec 02 §3, 04 §7)', () => {
  it('suiteError builds a throwable SuiteError with the given fields', () => {
    const error = suiteError('QUERY_ERROR', 'syntax error at or near "selec"', {
      engineCode: '42601',
      position: { offset: 0, line: 1, column: 1 },
    });
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(SuiteErrorException);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', engineCode: '42601', retryable: false });
    expect(() => {
      throw error;
    }).toThrow('syntax error');
  });

  it('isSuiteError accepts plain SuiteErrors and thrown ones, and nothing else', () => {
    expect(isSuiteError({ code: 'CANCELLED', message: 'Cancelled', retryable: false })).toBe(true);
    expect(isSuiteError(suiteError('CANCELLED', 'Cancelled'))).toBe(true);
    expect(isSuiteError({ code: 'NOPE', message: 'x', retryable: false })).toBe(false);
    expect(isSuiteError(new Error('plain'))).toBe(false);
    expect(isSuiteError(null)).toBe(false);
  });

  it('toPlainSuiteError keeps only the contract fields, so it can cross a port', () => {
    const plain = toPlainSuiteError(suiteError('IO_ERROR', 'Disk full', { data: { path: '/tmp/x' } }));
    expect(Object.getPrototypeOf(plain)).toBe(Object.prototype);
    expect(plain).toEqual({
      code: 'IO_ERROR',
      message: 'Disk full',
      retryable: false,
      data: { path: '/tmp/x' },
    });
    expect(SuiteErrorSchema.parse(plain)).toEqual(plain);
    expect(JSON.parse(JSON.stringify(suiteError('IO_ERROR', 'Disk full')))).toEqual({
      code: 'IO_ERROR',
      message: 'Disk full',
      retryable: false,
    });
  });

  it('toSuiteError never leaks the text of an unknown error', () => {
    const wrapped = toSuiteError(new Error('connect postgres://admin:hunter2@db failed'));
    expect(wrapped).toEqual({ code: 'INTERNAL', message: 'Internal error', retryable: false });
    expect(toSuiteError(suiteError('AUTH_FAILED', 'Password authentication failed'))).toMatchObject({
      code: 'AUTH_FAILED',
    });
  });

  it('has the Projects and Servers codes (suite integration design §4.4)', () => {
    for (const code of [
      'PROJECT_FOLDER_MISSING',
      'PROJECT_FOLDER_TAKEN',
      'PROJECT_FILE_INVALID',
      'SERVER_IN_USE',
    ])
      expect(SUITE_ERROR_CODES, code).toContain(code);
    const uses = [
      { kind: 'projectLink', projectId: 'p1', projectName: 'shop', environmentKey: 'production' },
    ];
    const error = suiteError('SERVER_IN_USE', 'The Server is in use', { data: { uses } });
    expect(ServerInUseDataSchema.parse(error.data)).toEqual({ uses });
  });

  it('has the theme codes (theming design §10)', () => {
    for (const code of ['THEME_EXISTS', 'THEME_INVALID']) expect(SUITE_ERROR_CODES, code).toContain(code);
    expect(ThemeInvalidDataSchema.parse({ reason: 'syntax', line: 3 })).toEqual({
      reason: 'syntax',
      line: 3,
    });
    expect(ThemeInvalidDataSchema.safeParse({ reason: 'other' }).success).toBe(false);
    expect(ThemeExistsDataSchema.parse({ id: 'custom:Midnight' })).toEqual({ id: 'custom:Midnight' });
  });

  it('has the account and review codes, with their data (review design §3.6)', () => {
    for (const code of ['ACCOUNT_REQUIRED', 'REMOTE_FORBIDDEN', 'RATE_LIMITED', 'REVIEW_STALE'])
      expect(SUITE_ERROR_CODES, code).toContain(code);
    expect(AccountRequiredDataSchema.parse({ host: 'github.com' })).toEqual({ host: 'github.com' });
    expect(
      RemoteForbiddenDataSchema.safeParse({ reason: 'appNotInstalled', installUrl: 'https://x' }).success,
    ).toBe(true);
    expect(RemoteForbiddenDataSchema.safeParse({ reason: 'other' }).success).toBe(false);
    expect(RateLimitedDataSchema.safeParse({ resetAt: '2026-10-21T14:05:00Z' }).success).toBe(true);
    expect(AccountAuthFailedDataSchema.safeParse({ reason: 'revoked' }).success).toBe(true);
    const sha = (c: string) => c.repeat(40);
    expect(ReviewStaleDataSchema.safeParse({ testedSha: sha('a'), headSha: sha('b') }).success).toBe(true);
    expect(ReviewStaleDataSchema.safeParse({ testedSha: 'abc', headSha: sha('b') }).success).toBe(false);
  });

  it('has the egress and preview codes (suite principles §3.2 and §4.4)', () => {
    for (const code of ['EGRESS_DENIED', 'PREVIEW_REQUIRED']) expect(SUITE_ERROR_CODES, code).toContain(code);
    const denied = { host: 'tracker.example.com', port: 443, applet: 'code', reason: 'Composer install' };
    const egress = suiteError('EGRESS_DENIED', 'Blocked a connection', { data: denied });
    expect(EgressDeniedDataSchema.parse(egress.data)).toEqual(denied);
    expect(EgressDeniedDataSchema.safeParse({ ...denied, port: 0 }).success).toBe(false);
    const missing = { riskClass: 'write', target: 'shop-prod', reason: 'mismatch' };
    const preview = suiteError('PREVIEW_REQUIRED', 'Preview first', { data: missing });
    expect(PreviewRequiredDataSchema.parse(preview.data)).toEqual(missing);
    expect(isSuiteError(toPlainSuiteError(preview))).toBe(true);
  });

  // 2.49.0 (02 §5.az): the details a renderer can name, never a secret.
  it('names the missing tool by its id, and only a known one', () => {
    expect(TOOL_IDS).toEqual(
      expect.arrayContaining(['git', 'node', 'php', 'npm', 'pg_dump', ...CLOUD_TOOLS]),
    );
    expect(toolData('git')).toEqual({ tool: 'git' });
    for (const other of ['/usr/bin/git', 'git --version', 'code', ''])
      expect(toolData(other), other).toEqual({});
    const error = suiteError('TOOL_NOT_FOUND', 'git was not found', { data: { ...toolData('git') } });
    expect(ToolNotFoundDataSchema.parse(error.data)).toEqual({ tool: 'git' });
    expect(ToolNotFoundDataSchema.parse({ phase: 'tunnel' })).toEqual({});
    expect(ToolNotFoundDataSchema.safeParse({ tool: '/usr/bin/git' }).success).toBe(false);
  });

  it('names the host and port of a refused connection, never a URL or a user', () => {
    expect(endpointData('db.example.com', 5432)).toEqual({ host: 'db.example.com', port: 5432 });
    expect(endpointData('::1', 22)).toEqual({ host: '::1', port: 22 });
    expect(endpointData(null, null)).toEqual({});
    for (const host of ['postgres://u:pw@db', 'deploy@bastion', 'db/x', 'db?x', 'a b', ''])
      expect(endpointData(host, 5432), host).toEqual({ port: 5432 });
    for (const port of [0, 65_536, 1.5])
      expect(endpointData('db', port), String(port)).toEqual({ host: 'db' });
    expect(ConnectionErrorDataSchema.parse({ host: 'db', port: 3306 })).toEqual({ host: 'db', port: 3306 });
    expect(ConnectionErrorDataSchema.safeParse({ host: 'user@db' }).success).toBe(false);
  });
});
