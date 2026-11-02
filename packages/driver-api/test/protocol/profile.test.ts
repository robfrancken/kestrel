import { describe, expect, it } from 'vitest';

import { FAKE_DIALECT_PROFILE } from '#driver-api/index';
import { DialectProfileSchema, type DialectProfile } from '#driver-api/protocol';

// The declarative dialect profile (WP 5.1 §3.4.3, §3.5 items 4 and 5): the core quotes with it and the gate lexes
// with its sqlToolsDialect, so the two must agree, and its explain prefix can only ask for a plan.

const ok = (changes: Partial<DialectProfile> | Record<string, unknown>): boolean =>
  DialectProfileSchema.safeParse({ ...FAKE_DIALECT_PROFILE, ...changes }).success;

describe('DialectProfileSchema', () => {
  it('accepts the fake driver’s profile', () => {
    expect(DialectProfileSchema.safeParse(FAKE_DIALECT_PROFILE).error).toBeUndefined();
  });

  it.each([
    'EXPLAIN ANALYZE',
    'explain analyse',
    'EXPLAIN (ANALYZE)',
    'EXPLAIN; DROP',
    'SELECT',
    'PRAGMA',
    'EXPLAINX',
  ])('refuses the explain prefix %j', (explainPrefix) => {
    expect(ok({ explainPrefix })).toBe(false);
  });

  it('takes a plan-only explain prefix, or none', () => {
    expect(ok({ explainPrefix: 'EXPLAIN' })).toBe(true);
    expect(ok({ explainPrefix: 'explain (format json)' })).toBe(true);
    expect(ok({ explainPrefix: null })).toBe(true);
    expect(ok({ explainPrefix: `EXPLAIN ${'x'.repeat(57)}` })).toBe(false);
  });

  it('takes only one-character quotes from the known pairs', () => {
    expect(ok({ identifier: { open: '""', close: '""' } })).toBe(false);
    expect(ok({ identifier: { open: "'", close: "'" } })).toBe(false);
    expect(ok({ identifier: { open: '[', close: '[' } })).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ['mysql without backslash escapes', { sqlToolsDialect: 'mysql', identifier: { open: '`', close: '`' } }],
    ['postgres with backslash escapes', { string: { backslashEscapes: true, nationalPrefix: null } }],
    ['postgres with backtick identifiers', { identifier: { open: '`', close: '`' } }],
    [
      'mysql with double-quoted identifiers, which it reads as strings',
      { sqlToolsDialect: 'mysql', string: { backslashEscapes: true, nationalPrefix: null } },
    ],
    ['postgres with bracket identifiers', { identifier: { open: '[', close: ']' } }],
    // sql-tools ends a [...] name at its first ], so a doubled ]] inside one would close it early.
    ['sqlite with bracket identifiers', { sqlToolsDialect: 'sqlite', identifier: { open: '[', close: ']' } }],
    [
      'sqlserver with bracket identifiers',
      { sqlToolsDialect: 'sqlserver', identifier: { open: '[', close: ']' } },
    ],
  ])('refuses a profile whose quoting disagrees with its lexer: %s', (_name, changes) => {
    expect(ok(changes)).toBe(false);
  });

  it('takes quoting that matches its lexer', () => {
    const mysql = {
      sqlToolsDialect: 'mysql',
      identifier: { open: '`', close: '`' },
      string: { backslashEscapes: true, nationalPrefix: null },
    };
    expect(ok(mysql)).toBe(true);
    expect(ok({ sqlToolsDialect: 'sqlite', identifier: { open: '`', close: '`' } })).toBe(true);
    expect(ok({ sqlToolsDialect: 'sqlserver', identifier: { open: '"', close: '"' } })).toBe(true);
  });

  it('refuses a literal keyword or type that is more than a word', () => {
    expect(ok({ literals: { date: { form: 'typed', keyword: "DATE'" } } })).toBe(false);
    expect(ok({ literals: { date: { form: 'cast', type: 'date)' } } })).toBe(false);
    expect(ok({ literals: { date: { form: 'typed', keyword: 'DATE' } } })).toBe(true);
  });

  it('takes one word as a keyword or type, optionally WITH or WITHOUT TIME ZONE', () => {
    expect(ok({ literals: { date: { form: 'typed', keyword: 'TRUE OR DATE' } } })).toBe(false);
    expect(ok({ literals: { date: { form: 'cast', type: 'date or 1' } } })).toBe(false);
    expect(ok({ literals: { date: { form: 'typed', keyword: 'DATE ' } } })).toBe(false);
    expect(ok({ literals: { timestampTz: { form: 'typed', keyword: 'TIMESTAMP WITH TIME ZONE' } } })).toBe(
      true,
    );
    expect(ok({ literals: { time: { form: 'cast', type: 'time without time zone' } } })).toBe(true);
    expect(ok({ literals: { time: { form: 'cast', type: 'time with  time zone' } } })).toBe(false);
  });

  it('writes bytes only as hex, and hex only for bytes, with quotes that close', () => {
    expect(ok({ literals: { bytes: { form: 'hex', prefix: "X'", suffix: "'" } } })).toBe(true);
    expect(ok({ literals: { bytes: { form: 'hex', prefix: '0x', suffix: '' } } })).toBe(true);
    expect(ok({ literals: { bytes: { form: 'string' } } })).toBe(false);
    expect(ok({ literals: { date: { form: 'hex', prefix: "X'", suffix: "'" } } })).toBe(false);
    expect(ok({ literals: { bytes: { form: 'hex', prefix: "X'", suffix: '' } } })).toBe(false);
    expect(ok({ literals: { bytes: { form: 'hex', prefix: "'\\", suffix: "'" } } })).toBe(false);
    expect(ok({ literals: { bytes: { form: 'hex', prefix: "X'", suffix: "x'" } } })).toBe(false);
    expect(ok({ literals: { bytes: { form: 'hex', prefix: 'X;', suffix: '' } } })).toBe(false);
    expect(ok({ literals: { bytes: { form: 'hex', prefix: "'\\x", suffix: "'" } } })).toBe(true);
    // Balanced counts aren't enough: '"' is a whole string, and the suffix then opens a quoted name.
    expect(ok({ literals: { bytes: { form: 'hex', prefix: `'"'`, suffix: '"' } } })).toBe(false);
    expect(ok({ literals: { bytes: { form: 'hex', prefix: `"'"`, suffix: "'" } } })).toBe(false);
  });

  it('writes numbers raw only for bigint and decimal', () => {
    expect(ok({ literals: { decimal: { form: 'number' } } })).toBe(true);
    expect(ok({ literals: { date: { form: 'number' } } })).toBe(false);
  });

  it('refuses booleans outside the known pairs, and a lexer it does not know', () => {
    expect(ok({ booleans: { true: 'yes', false: 'no' } })).toBe(false);
    expect(ok({ booleans: { true: '1', false: '0' } })).toBe(true);
    expect(ok({ sqlToolsDialect: 'oracle' })).toBe(false);
  });
});
