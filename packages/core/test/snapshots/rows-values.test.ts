import { describe, expect, it } from 'vitest';

import { isSecretColumn } from '#core/snapshots/rows/secret';
import { compareKeys, cutValue, VALUE_MAX_BYTES } from '#core/snapshots/rows/values';

// Capture and snapshot design §10.3 and §14 (WP 13.19b): the key order the merge follows, which is the byte order the
// rows snapshot's SELECT asks for (code points for text, numbers by value); values cut at 1 KiB; and the secret
// columns (§13.1's secret names, and the secret-looking key names the app redacts elsewhere) a diff shows redacted.

describe('the key order', () => {
  it('orders numbers by value, big integers and decimals too', () => {
    expect(compareKeys([2], [10])).toBeLessThan(0);
    expect(
      compareKeys([{ $t: 'bigint', v: '9007199254740993' }], [{ $t: 'bigint', v: '9007199254740992' }]),
    ).toBeGreaterThan(0);
    expect(compareKeys([{ $t: 'decimal', v: '-10.5' }], [{ $t: 'decimal', v: '-2' }])).toBeLessThan(0);
    expect(compareKeys([{ $t: 'decimal', v: '1.10' }], [{ $t: 'decimal', v: '1.1' }])).toBe(0);
    expect(compareKeys([{ $t: 'decimal', v: '0.25' }], [3])).toBeLessThan(0);
  });

  it('orders text by code point, as a byte-order collation does, not by UTF-16 unit', () => {
    expect(compareKeys(['B'], ['a'])).toBeLessThan(0);
    // U+1F600 is past U+FFFD by code point, though its first UTF-16 unit (0xD83D) is below 0xFFFD.
    expect(compareKeys(['\u{1F600}'], ['�'])).toBeGreaterThan(0);
    expect(compareKeys(['ab'], ['abc'])).toBeLessThan(0);
    expect(compareKeys([{ $t: 'date', v: '2026-01-02' }], [{ $t: 'date', v: '2026-01-10' }])).toBeLessThan(0);
  });

  it('compares composite keys column by column, and types by SQLite’s rank', () => {
    expect(compareKeys([1, 'b'], [1, 'a'])).toBeGreaterThan(0);
    expect(compareKeys([1, 'a'], [2, 'a'])).toBeLessThan(0);
    expect(compareKeys([null], [0])).toBeLessThan(0);
    expect(compareKeys([99], ['1'])).toBeLessThan(0);
    expect(compareKeys(['z'], [{ $t: 'binary', size: 1, hex: '00' }])).toBeLessThan(0);
  });
});

describe('a value in a diff', () => {
  it('is cut at 1 KiB into a large value that says its size', () => {
    expect(cutValue('short')).toBe('short');
    const long = 'é'.repeat(VALUE_MAX_BYTES);
    const cut = cutValue(long);
    expect(cut).toMatchObject({ $t: 'large', kind: 'text', size: Buffer.byteLength(long) });
    expect(Buffer.byteLength((cut as { preview: string }).preview)).toBeLessThanOrEqual(VALUE_MAX_BYTES);
    expect(cutValue({ $t: 'json', v: `[${'1,'.repeat(VALUE_MAX_BYTES)}1]` })).toMatchObject({
      $t: 'large',
      kind: 'json',
    });
    expect(cutValue({ $t: 'decimal', v: '1.5' })).toEqual({ $t: 'decimal', v: '1.5' });
  });
});

describe('a secret column', () => {
  it('is one of §13.1’s secret names, as whole words, or a secret-looking key name', () => {
    for (const name of [
      'password',
      'Password_Hash',
      'remember_token',
      'api_token',
      'token_expires_at',
      'client_secret',
      'two_factor_recovery_codes',
      'stripe_api_key',
      'private_key',
      'password_confirmation',
      'laravel_session',
    ])
      expect(isSecretColumn(name), name).toBe(true);
    for (const name of ['name', 'email', 'tokenizer', 'notes', 'status', 'secretary_id'])
      expect(isSecretColumn(name), name).toBe(false);
  });
});
