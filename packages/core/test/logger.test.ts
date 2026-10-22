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
