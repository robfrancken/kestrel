import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createFileLogger, redact } from '../src/server/logger';

const dirs: string[] = [];
const freshDir = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-logs-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('redact', () => {
  it('hides secret-named fields and URL passwords, at any depth', () => {
    expect(
      redact({
        password: 'hunter2',
        nested: { sshPassphrase: 'x', list: [{ token: 't' }] },
        url: 'postgres://admin:hunter2@db:5432/app',
        host: 'db',
      }),
    ).toEqual({
      password: '[redacted]',
      nested: { sshPassphrase: '[redacted]', list: [{ token: '[redacted]' }] },
      url: 'postgres://admin:[redacted]@db:5432/app',
      host: 'db',
    });
  });

  it('hides a token in a URL’s query string (WP 5.7: libsql://…?authToken=)', () => {
    expect(redact('libsql://h?tls=0&authToken=eyJ.x.y')).toBe('libsql://h?tls=0&authToken=[redacted]');
    expect(redact('libsql://h:8080?AUTHTOKEN=abc&tls=0')).toBe('libsql://h:8080?AUTHTOKEN=[redacted]&tls=0');
    expect(redact('https://h/x?token=a#frag')).toBe('https://h/x?token=[redacted]#frag');
    expect(redact('opened https://h/?access_token=b then failed')).toBe(
      'opened https://h/?access_token=[redacted] then failed',
    );
    for (const kept of ['https://h/?tokens=1', 'https://h/?mytoken=1', 'a token=1 in prose'])
      expect(redact(kept)).toBe(kept);
    expect(redact('postgres://u:p@h/db?authToken=t')).toBe(
      'postgres://u:[redacted]@h/db?authToken=[redacted]',
    );
  });

  // WP 5.19 plan §6 PR 2: an RDS IAM token is a presigned URL, and an Entra token a JWT. A CLI error that quotes one
  // must reach no log line whole.
  it('hides the X-Amz signature, security token and credential of a presigned URL', () => {
    const token =
      'db.x.rds.amazonaws.com:5432/?Action=connect&DBUser=me&X-Amz-Algorithm=AWS4-HMAC-SHA256' +
      '&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261102%2Fus-east-1%2Frds-db%2Faws4_request&X-Amz-Date=20261102T101010Z' +
      '&X-Amz-Expires=900&X-Amz-SignedHeaders=host&X-Amz-Security-Token=IQoJb3JpZ2luX2VjEJr%2F%2F&X-Amz-Signature=0123abcd';
    expect(redact(`the token ${token} was refused`)).toBe(
      'the token db.x.rds.amazonaws.com:5432/?Action=connect&DBUser=me&X-Amz-Algorithm=AWS4-HMAC-SHA256' +
        '&X-Amz-Credential=[redacted]&X-Amz-Date=20261102T101010Z&X-Amz-Expires=900&X-Amz-SignedHeaders=host' +
        '&X-Amz-Security-Token=[redacted]&X-Amz-Signature=[redacted] was refused',
    );
    expect(redact({ detail: 'x-amz-signature=feed01 at the start' })).toEqual({
      detail: 'x-amz-signature=[redacted] at the start',
    });
    for (const kept of ['X-Amz-Date=20261102T101010Z', 'X-Amz-SignedHeaders=host', 'my-X-Amz-Signature=1'])
      expect(redact(kept)).toBe(kept);
  });

  it('hides a JWT inside a string', () => {
    const jwt = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJvc3NyZGJtcyJ9.c2lnbmF0dXJlX2hlcmU';
    expect(redact(`az said: {"accessToken": "${jwt}"} (expired)`)).toBe(
      'az said: {"accessToken": "[redacted]"} (expired)',
    );
    expect(redact({ lines: [`token ${jwt}`] })).toEqual({ lines: ['token [redacted]'] });
    expect(redact('eyJ is not a token, nor a.b.c')).toBe('eyJ is not a token, nor a.b.c');
  });

  // WP 5.16 PR 2 (plan §1.2 item 8): a field whose name isSecretKeyName knows is hidden too, so an AI provider's key
  // in a field named apiKey or authorization never reaches a line. SECRET_NAME_PATTERN itself doesn't change.
  it('a field named apiKey, api_key or authorization is redacted', () => {
    expect(
      redact({
        apiKey: 'sk-ant-1',
        nested: { api_key: 'sk-2', Authorization: 'Bearer sk-3', 'x-api-key': 'k' },
      }),
    ).toEqual({
      apiKey: '[redacted]',
      nested: { api_key: '[redacted]', Authorization: '[redacted]', 'x-api-key': '[redacted]' },
    });
  });

  it('SECRET_NAME_PATTERN fields are still redacted, and other fields are not', () => {
    expect(
      redact({ sshPassphrase: 'p', ciphertext: 'c', provider: 'anthropic', keyPath: '/k', host: 'h' }),
    ).toEqual({
      sshPassphrase: '[redacted]',
      ciphertext: '[redacted]',
      provider: 'anthropic',
      keyPath: '/k',
      host: 'h',
    });
  });
});

describe('file logger', () => {
  it('writes redacted JSON lines at or above its level', () => {
    const logsDir = freshDir();
    const log = createFileLogger({ logsDir, level: 'info', now: () => '2026-10-02T00:00:00.000Z' });
    log.debug('hidden');
    log.info('connected', { url: 'mysql://root:pw@h/db', password: 'pw' });
    const lines = readFileSync(path.join(logsDir, 'core.log'), 'utf8').trim().split('\n');
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        time: '2026-10-02T00:00:00.000Z',
        level: 'info',
        msg: 'connected',
        url: 'mysql://root:[redacted]@h/db',
        password: '[redacted]',
      },
    ]);
  });

  it('rotates at maxBytes and keeps maxFiles files', () => {
    const logsDir = freshDir();
    const log = createFileLogger({ logsDir, level: 'info', maxBytes: 200, maxFiles: 3 });
    for (let i = 0; i < 40; i++) log.info(`line ${i}`, { padding: 'x'.repeat(40) });
    expect(readdirSync(logsDir).sort()).toEqual(['core.1.log', 'core.2.log', 'core.log']);
    expect(readFileSync(path.join(logsDir, 'core.log'), 'utf8')).toContain('line 39');
  });
});
