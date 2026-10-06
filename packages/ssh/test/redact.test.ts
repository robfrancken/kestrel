import { describe, expect, it } from 'vitest';

import { Redactor } from '../src/redact';
import { openSshKey, rsaPpk } from './helpers/keys';

describe('Redactor', () => {
  it('replaces every secret it was given, wherever it appears', () => {
    const redactor = new Redactor();
    redactor.add('hunter2');
    redactor.add('s3cr3t passphrase');
    redactor.add(null);
    redactor.add('');
    expect(redactor.redact('pw hunter2 and hunter2; key "s3cr3t passphrase"')).toBe(
      'pw [redacted] and [redacted]; key "[redacted]"',
    );
  });

  it('redacts longer secrets first so a secret inside another leaves nothing behind', () => {
    const redactor = new Redactor();
    redactor.add('abc');
    redactor.add('abcdef');
    expect(redactor.redact('x abcdef y abc')).toBe('x [redacted] y [redacted]');
  });

  it('treats regular-expression characters in secrets literally', () => {
    const redactor = new Redactor();
    redactor.add('a.b*c(d)');
    expect(redactor.redact('aXbbc(d) a.b*c(d)')).toBe('aXbbc(d) [redacted]');
  });

  it('removes private key blocks and PuTTY private lines without being told the key', () => {
    const redactor = new Redactor();
    const pem = openSshKey('ed25519');
    const ppk = rsaPpk();
    const text = redactor.redact(`before ${pem} middle ${ppk} after`);
    expect(text).not.toContain(pem.split('\n')[1] ?? 'unreachable');
    expect(text).not.toMatch(/Private-Lines: \d+\n[A-Za-z0-9+/=]{20,}/);
    expect(text).toContain('[redacted private key]');
    expect(text).toMatch(/^before .* middle .* after$/s);
  });

  it('masks password-like assignments', () => {
    expect(new Redactor().redact('password=abc passphrase: "xyz" Password=hello')).toBe(
      'password=[redacted] passphrase: [redacted] Password=[redacted]',
    );
  });
});
