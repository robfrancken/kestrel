import { suiteError, SuiteErrorException, type SecurityOperation } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { redactParamValues } from '#core/runtime/query/params';
import { passwordsOf, redactedError, redactSecrets } from '#core/users/redact';
import { redactTexts } from '#core/util/redact';

// Passwords out of every message (WP 5.11 plan §2.6, Task 4.4): each password of a batch, its SQL-literal forms and
// anything shaped like a verifier or a hash become [redacted] in errors and in console entries' error text.

const ops: SecurityOperation[] = [
  { kind: 'setPassword', name: 'a', password: "it's\\here" },
  {
    kind: 'createPrincipal',
    principal: { name: 'b', kind: 'user', canLogin: true, attributes: {}, password: 'Tr0ub4dor&3' },
  },
  { kind: 'setPassword', name: 'c', password: 'abc' },
  { kind: 'dropPrincipal', name: 'd' },
];

describe('redactTexts', () => {
  it('replaces each value of four characters or more, and leaves shorter ones', () => {
    expect(redactTexts('pass secret and secret, abc', ['secret', 'abc'])).toBe(
      'pass [redacted] and [redacted], abc',
    );
  });

  it('is what redactParamValues uses for secret-looking parameters', () => {
    expect(redactParamValues('bad input "hunter22" for id 42', { password: 'hunter22', id: 42 })).toBe(
      'bad input "[redacted]" for id 42',
    );
  });
});

describe('passwordsOf', () => {
  it('collects every password in the batch', () => {
    expect(passwordsOf(ops)).toEqual(["it's\\here", 'Tr0ub4dor&3', 'abc']);
  });
});

describe('redactSecrets', () => {
  const passwords = passwordsOf(ops);

  it('removes a password and its literal forms', () => {
    for (const form of [
      "it's\\here",
      "it''s\\here",
      "it''s\\\\here",
      "it's\\\\here",
      "it\\'s\\\\here",
      'Tr0ub4dor&3',
    ])
      expect(redactSecrets(`near '${form}' at line 1`, passwords), form).toBe("near '[redacted]' at line 1");
  });

  it('removes anything shaped like a verifier or a hash', () => {
    for (const secret of [
      'SCRAM-SHA-256$4096:c2FsdA==$c3RvcmVk:c2VydmVy',
      'md5' + '0123456789abcdef'.repeat(2),
      '*' + '0123456789ABCDEF0123456789ABCDEF01234567',
      '$A$005$abcdefghijklmnopqrstu',
    ])
      expect(redactSecrets(`syntax error near '${secret}'`, [])).toBe("syntax error near '[redacted]'");
  });

  it('leaves everything else, short passwords included', () => {
    expect(redactSecrets('role "abc" does not exist', passwords)).toBe('role "abc" does not exist');
  });
});

describe('redactedError', () => {
  it('redacts the message, detail and hint, and keeps the rest', () => {
    const error = suiteError('QUERY_ERROR', "near 'Tr0ub4dor&3'", {
      detail: 'Tr0ub4dor&3',
      hint: 'not Tr0ub4dor&3',
      engineCode: '1064',
      data: { executedStatements: 2 },
    });
    const redacted = redactedError(error, passwordsOf(ops));
    expect(redacted).toBeInstanceOf(SuiteErrorException);
    expect(JSON.stringify(redacted)).not.toContain('Tr0ub4dor');
    expect(redacted).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '1064',
      data: { executedStatements: 2 },
    });
    expect([redacted.message, redacted.detail, redacted.hint]).toEqual([
      "near '[redacted]'",
      '[redacted]',
      'not [redacted]',
    ]);
  });

  it('turns anything that isn’t a SuiteError into one without its text', () => {
    const redacted = redactedError(new Error('Tr0ub4dor&3'), passwordsOf(ops));
    expect(redacted.code).toBe('INTERNAL');
    expect(JSON.stringify(redacted)).not.toContain('Tr0ub4dor');
  });
});
