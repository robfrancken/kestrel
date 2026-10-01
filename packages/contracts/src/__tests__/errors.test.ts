import { describe, expect, it } from 'vitest';

import { FtErrorException, FtErrorSchema, ftError, isFtError, toFtError, toPlainFtError } from '../index';

describe('FtError helpers (spec 02 §3, 04 §7)', () => {
  it('ftError builds a throwable FtError with the given fields', () => {
    const error = ftError('QUERY_ERROR', 'syntax error at or near "selec"', {
      engineCode: '42601',
      position: { offset: 0, line: 1, column: 1 },
    });
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(FtErrorException);
    expect(error).toMatchObject({ code: 'QUERY_ERROR', engineCode: '42601', retryable: false });
    expect(() => {
      throw error;
    }).toThrow('syntax error');
  });

  it('isFtError accepts plain FtErrors and thrown ones, and nothing else', () => {
    expect(isFtError({ code: 'CANCELLED', message: 'Cancelled', retryable: false })).toBe(true);
    expect(isFtError(ftError('CANCELLED', 'Cancelled'))).toBe(true);
    expect(isFtError({ code: 'NOPE', message: 'x', retryable: false })).toBe(false);
    expect(isFtError(new Error('plain'))).toBe(false);
    expect(isFtError(null)).toBe(false);
  });

  it('toPlainFtError keeps only the contract fields, so it can cross a port', () => {
    const plain = toPlainFtError(ftError('IO_ERROR', 'Disk full', { data: { path: '/tmp/x' } }));
    expect(Object.getPrototypeOf(plain)).toBe(Object.prototype);
    expect(plain).toEqual({
      code: 'IO_ERROR',
      message: 'Disk full',
      retryable: false,
      data: { path: '/tmp/x' },
    });
    expect(FtErrorSchema.parse(plain)).toEqual(plain);
    expect(JSON.parse(JSON.stringify(ftError('IO_ERROR', 'Disk full')))).toEqual({
      code: 'IO_ERROR',
      message: 'Disk full',
      retryable: false,
    });
  });

  it('toFtError never leaks the text of an unknown error', () => {
    const wrapped = toFtError(new Error('connect postgres://admin:hunter2@db failed'));
    expect(wrapped).toEqual({ code: 'INTERNAL', message: 'Internal error', retryable: false });
    expect(toFtError(ftError('AUTH_FAILED', 'Password authentication failed'))).toMatchObject({
      code: 'AUTH_FAILED',
    });
  });
});
