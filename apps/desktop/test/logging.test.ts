import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createMainLogger, redact } from '../src/main/logging';

let dir = '';
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const lines = (file: string): Record<string, unknown>[] =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe('redact', () => {
  it('scrubs secret-named fields and URL credentials', () => {
    expect(
      redact({
        password: 'p',
        nested: { sshPassphrase: 'x', privateKey: 'k', token: 't', ok: 'fine' },
        url: 'postgres://me:hunter2@host/db',
      }),
    ).toEqual({
      password: '[redacted]',
      nested: { sshPassphrase: '[redacted]', privateKey: '[redacted]', token: '[redacted]', ok: 'fine' },
      url: 'postgres://me:[redacted]@host/db',
    });
  });
});

describe('createMainLogger', () => {
  it('writes redacted JSON lines to main.log', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-log-'));
    const log = createMainLogger({ logsDir: dir, level: 'info', now: () => 'T' });
    log.info('Open request', { url: 'mysql://root:secret@h/db', plaintext: 'nope' });
    log.debug('hidden');
    expect(lines(path.join(dir, 'main.log'))).toEqual([
      {
        time: 'T',
        level: 'info',
        msg: 'Open request',
        url: 'mysql://root:[redacted]@h/db',
        plaintext: '[redacted]',
      },
    ]);
    expect(log.file).toBe(path.join(dir, 'main.log'));
  });

  it('rotates at the size limit and keeps a bounded number of files', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-log-'));
    const log = createMainLogger({ logsDir: dir, level: 'info', maxBytes: 200, maxFiles: 3 });
    for (let i = 0; i < 40; i++) log.info(`line ${i}`, { pad: 'x'.repeat(40) });
    expect(existsSync(path.join(dir, 'main.1.log'))).toBe(true);
    expect(existsSync(path.join(dir, 'main.2.log'))).toBe(true);
    expect(existsSync(path.join(dir, 'main.3.log'))).toBe(false);
  });
});
