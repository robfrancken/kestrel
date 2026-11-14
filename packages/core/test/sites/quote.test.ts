import { execFileSync } from 'node:child_process';

import { TEST_NAME_PATTERN } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { isFingerprint, isPort, isSafeText } from '#core/applets/sites/system/elevate';
import { applescriptString, powershellQuote, shellQuote } from '#core/util/shell-quote';

// What goes into an elevated script (sites Phase 3 plan §3.2.1): every value matches its pattern first, then one
// function quotes it for its language. Hostile values never pass a pattern; the quoting functions give back exactly
// what they were given, whatever it holds.

const HOSTILE = [
  "it's",
  'say "hi"',
  '`id`',
  '$(id)',
  '%PATH%',
  'a^b',
  'two\nlines',
  'carriage\rreturn',
  'nul\0byte',
  'semi;colon',
  'pipe|x',
  'amp&x',
  'redirect>x',
  'glob*',
  'bang!',
];

describe('the value patterns', () => {
  it('refuse every hostile value', () => {
    for (const value of HOSTILE) {
      expect(isSafeText(value), JSON.stringify(value)).toBe(false);
      expect(TEST_NAME_PATTERN.test(value), JSON.stringify(value)).toBe(false);
      expect(isFingerprint(value), JSON.stringify(value)).toBe(false);
    }
  });

  it('take the paths and words the plans use, and ports and fingerprints only in their forms', () => {
    for (const value of [
      '/etc/resolver/test',
      '/etc/systemd/resolved.conf.d/60-app-test.conf',
      'C:\\Windows\\System32\\drivers\\etc\\hosts',
      '/Users/dev/Library/Application Support/App/sites/ca.pem',
      'systemd-resolved',
      'net.ipv4.ip_unprivileged_port_start=80',
    ])
      expect(isSafeText(value), value).toBe(true);
    expect(isSafeText('')).toBe(false);
    expect([isPort(15353), isPort(1), isPort(65_535)]).toEqual([true, true, true]);
    expect([isPort(0), isPort(65_536), isPort(1.5), isPort(Number.NaN)]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect([isFingerprint('a'.repeat(64)), isFingerprint('0'.repeat(40))]).toEqual([true, true]);
    expect([isFingerprint('A'.repeat(64)), isFingerprint('a'.repeat(39))]).toEqual([false, false]);
  });
});

describe('the quoting functions', () => {
  const quotable = HOSTILE.filter((value) => !value.includes('\0'));

  it('shellQuote: sh reads each value back byte for byte', () => {
    for (const value of quotable) {
      const echoed = execFileSync('/bin/sh', ['-c', `printf '%s' ${shellQuote(value)}`]).toString();
      expect(echoed, JSON.stringify(value)).toBe(value);
    }
  });

  it('powershellQuote: a single-quoted string, every kind of single quote doubled', () => {
    expect(powershellQuote("it's")).toBe("'it''s'");
    expect(powershellQuote('$(id) `x` %PATH%')).toBe("'$(id) `x` %PATH%'");
    expect(powershellQuote('a\u2019b\u2018c')).toBe("'a\u2019\u2019b\u2018\u2018c'");
    expect(() => powershellQuote('nul\0')).toThrow();
  });

  it('applescriptString: a double-quoted string, its backslashes and quotes escaped', () => {
    expect(applescriptString('say "hi" \\ there')).toBe('"say \\"hi\\" \\\\ there"');
    expect(() => applescriptString('nul\0')).toThrow();
  });

  it.skipIf(process.platform !== 'darwin')('applescriptString: osascript reads each value back', () => {
    // One osascript for every value, joined by a separator none of them holds.
    const separator = '<<next>>';
    const joined = quotable.map(applescriptString).join(` & ${applescriptString(separator)} & `);
    const echoed = execFileSync('osascript', ['-e', `return ${joined}`]).toString();
    // osascript ends its output with one newline.
    expect(echoed.replace(/\n$/, '').split(separator)).toEqual(quotable);
  });
});
