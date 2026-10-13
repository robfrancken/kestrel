import { describe, expect, it } from 'vitest';

import {
  SuiteErrorException,
  SuiteErrorSchema,
  suiteError,
  isSuiteError,
  toSuiteError,
  toPlainSuiteError,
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
});
