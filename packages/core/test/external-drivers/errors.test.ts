import { suiteError, type ColumnMeta } from '@suite/contracts';
import type { IntrospectionStatement } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { NOTICES_MAX } from '#core/external-drivers/limits';
import { params, SCRIPTED_CAPABILITIES, scriptedDriver } from './scripted';

// R5, review focus 3 (WP 5.1 PR 2, plan §3.7, approval change 5): every text the driver sends is redacted with the
// session's secrets, then cut. The canary driver echoes the password and the TLS key into each: an error's message,
// detail and hint, a notice, an introspection statement's sql and error, ServerInfo.version and flavor,
// ExecuteResult.command, and its own name and version. None of them survives.

const { password, ssl } = params();
const PASSWORD = password;
const TLS_KEY = ssl.key;
const echo = (what: string) => `${what}: ${PASSWORD} and ${TLS_KEY}`;
const COLUMNS: ColumnMeta[] = [{ name: 'n', typeName: 'int', kind: 'number', nullable: true, source: null }];

/** A driver that echoes both secrets in every text it can. */
function echoing() {
  const driver = scriptedDriver();
  driver.on('initialize', () => ({
    protocol: '1.0',
    driver: { name: echo('name').slice(0, 256), version: echo('v').slice(0, 256) },
    engines: [{ id: 'scripted', bulkTables: true }],
  }));
  driver.on('session.open', () => ({
    sessionId: 's1',
    server: { version: echo('version'), versionNumber: 1, flavor: echo('f').slice(0, 64) },
    backendId: null,
    capabilities: SCRIPTED_CAPABILITIES,
  }));
  return driver;
}

const leaks = (value: unknown): boolean => {
  const text = JSON.stringify(value);
  return text.includes(PASSWORD) || text.includes(TLS_KEY);
};

describe('redaction', () => {
  it('ServerInfo.version and flavor, and the driver’s name and version', async () => {
    const driver = echoing();
    const session = await driver.descriptor().connect(params(), new AbortController().signal);
    expect(session.server.version).toBe('version: [redacted] and [redacted]');
    expect(leaks(session.server)).toBe(false);
    expect(leaks(driver.host.driver)).toBe(false);
  });

  it('an error’s message, detail and hint', async () => {
    const driver = echoing();
    const session = await driver.descriptor().connect(params(), new AbortController().signal);
    driver.on('session.execute', () => {
      throw suiteError('QUERY_ERROR', echo('message'), { detail: echo('detail'), hint: echo('hint') });
    });
    const error = await session
      .execute('SELECT 1', {
        signal: new AbortController().signal,
        batchSize: 10,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', message: 'message: [redacted] and [redacted]' });
    expect(leaks(error)).toBe(false);
    expect((error as { detail: string }).detail).toContain('[redacted]');
  });

  it('a connect error, and a protocol violation’s excerpt', async () => {
    const driver = echoing();
    driver.on('session.open', () => {
      throw suiteError('AUTH_FAILED', echo('auth'));
    });
    const error = await driver
      .descriptor()
      .connect(params(), new AbortController().signal)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AUTH_FAILED' });
    expect(leaks(error)).toBe(false);
    // The secrets linger after a failed connect, so a late line can't leak them either.
    driver.notify(echo('bad notification'), {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(driver.host.violations).toHaveLength(1);
    expect(leaks(driver.host.violations)).toBe(false);
  });

  it('ExecuteResult.command, and notices, the 1,001st replaced by one count', async () => {
    const driver = echoing();
    const session = await driver.descriptor().connect(params(), new AbortController().signal);
    driver.on('session.execute', (p) => {
      const executionId = p['executionId'] as string;
      driver.notify('rows.columns', { executionId, columns: COLUMNS });
      for (let n = 0; n <= NOTICES_MAX + 4; n++)
        driver.notify('session.notice', { executionId, message: echo(`notice ${n}`) });
      driver.notify('session.notice', { executionId, message: `${'x'.repeat(10_000)}` });
      return {
        result: {
          returnedRows: true,
          rowsAffected: null,
          command: echo('c').slice(0, 64),
          lastInsertId: null,
        },
        transaction: 'idle',
      };
    });
    const notices: string[] = [];
    const result = await session.execute('SELECT 1', {
      signal: new AbortController().signal,
      batchSize: 10,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
      onNotice: (message) => notices.push(message),
    });
    expect(leaks(result)).toBe(false);
    expect(notices).toHaveLength(NOTICES_MAX + 1);
    expect(leaks(notices)).toBe(false);
    expect(notices[0]).toBe('notice 0: [redacted] and [redacted]');
    expect(notices.at(-1)).toMatch(/^6 more notices were left out/);
  });

  it('cuts a notice at 4 KiB and an error message at 4 KiB', async () => {
    const driver = echoing();
    const session = await driver.descriptor().connect(params(), new AbortController().signal);
    driver.on('session.execute', (p) => {
      driver.notify('session.notice', { executionId: p['executionId'], message: 'n'.repeat(10_000) });
      throw suiteError('QUERY_ERROR', 'm'.repeat(10_240), { detail: 'd'.repeat(40_000) });
    });
    const notices: string[] = [];
    const error = await session
      .execute('SELECT 1', {
        signal: new AbortController().signal,
        batchSize: 10,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
        onNotice: (message) => notices.push(message),
      })
      .then(
        () => ({ message: '', detail: '' }),
        (e: unknown) => e as { message: string; detail: string },
      );
    expect(notices[0]).toHaveLength(4096);
    expect(error.message).toHaveLength(4096);
    expect(error.detail).toHaveLength(16_384);
  });

  it('an introspection statement’s sql and error, at most 1,000 per call', async () => {
    const driver = echoing();
    const session = await driver.descriptor().connect(params(), new AbortController().signal);
    driver.on('introspect.databases', (_p, id) => {
      for (let n = 0; n < 1005; n++)
        driver.notify('introspect.statement', {
          requestId: id,
          statement: {
            sql: echo(`SELECT ${n}`),
            startedAt: '2026-11-02T00:00:00Z',
            durationMs: 1,
            status: 'error',
            rowCount: null,
            error: echo('failed'),
          },
        });
      return ['app'];
    });
    const statements: IntrospectionStatement[] = [];
    await expect(
      session.introspector.databases({ onStatement: (statement) => statements.push(statement) }),
    ).resolves.toEqual(['app']);
    expect(statements).toHaveLength(1000);
    expect(leaks(statements)).toBe(false);
    expect(statements[0]).toMatchObject({ sql: 'SELECT 0: [redacted] and [redacted]' });
  });

  it('a statement for no pending introspection call is a violation', async () => {
    const driver = echoing();
    await driver.descriptor().connect(params(), new AbortController().signal);
    driver.notify('introspect.statement', {
      requestId: 999,
      statement: { sql: 'x', startedAt: 'x', durationMs: 0, status: 'ok', rowCount: null, error: null },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(driver.host.violations[0]).toMatch(/no pending introspection call/);
  });
});
