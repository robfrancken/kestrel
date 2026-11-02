import { suiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { DRIVER_ERROR_CODES, JSON_RPC_CODES, fromJsonRpcError, toJsonRpcError } from '#driver-api/protocol';

// The error mapping (WP 5.1 §3.3.4): a driver can name only the codes a database error can have, never one the core or
// the UI acts on.

describe('fromJsonRpcError', () => {
  it('reads method not found as UNSUPPORTED', () => {
    expect(fromJsonRpcError({ code: JSON_RPC_CODES.methodNotFound, message: 'no locks' })).toEqual({
      code: 'UNSUPPORTED',
      message: 'no locks',
      retryable: false,
    });
  });

  it('never lets a driver name a code the core acts on', () => {
    for (const code of [
      'EGRESS_DENIED',
      'CONFIRMATION_REQUIRED',
      'SECRET_UNAVAILABLE',
      'PREVIEW_REQUIRED',
      'NOPE',
    ])
      expect(fromJsonRpcError({ code: -32000, message: 'x', data: { code } }).code, code).toBe('QUERY_ERROR');
    expect(fromJsonRpcError({ code: -32603, message: 'x' }).code).toBe('QUERY_ERROR');
  });

  it('keeps an allowed code and the fields it may carry, and drops the rest', () => {
    const error = fromJsonRpcError(
      {
        code: -32000,
        message: 'bad password',
        data: { code: 'AUTH_FAILED', engineCode: '28P01', retryable: true, hint: 'h', detail: 'd', extra: 1 },
      },
      'SELECT 1',
    );
    expect(error).toEqual({
      code: 'AUTH_FAILED',
      message: 'bad password',
      engineCode: '28P01',
      detail: 'd',
      hint: 'h',
      retryable: true,
    });
  });

  it('places a position in the statement, and drops one it can’t place', () => {
    const sql = 'SELECT 1\nFROM nowhere';
    const at = (position: unknown, text?: string) =>
      fromJsonRpcError({ code: -32000, message: 'x', data: { code: 'QUERY_ERROR', position } }, text)
        .position;
    expect(at(14, sql)).toEqual({ offset: 14, line: 2, column: 6 });
    expect(at(14)).toBeUndefined();
    expect(at(99, sql)).toBeUndefined();
    expect(at(-1, sql)).toBeUndefined();
    expect(at(1.5, sql)).toBeUndefined();
  });

  it('drops data fields of the wrong type or size', () => {
    const error = fromJsonRpcError({
      code: -32000,
      message: 'x',
      data: { code: 'QUERY_ERROR', engineCode: 'x'.repeat(33), retryable: 'yes', hint: 3 },
    });
    expect(error).toEqual({ code: 'QUERY_ERROR', message: 'x', retryable: false });
  });

  it.each([null, 'boom', 3, { code: 'x', message: 'y' }, { code: -32000 }, { code: 1.5, message: 'x' }])(
    'reads the malformed error %j as INTERNAL',
    (value) => {
      expect(fromJsonRpcError(value).code).toBe('INTERNAL');
    },
  );
});

describe('toJsonRpcError', () => {
  it.each(DRIVER_ERROR_CODES)('round-trips %s', (code) => {
    const wire = {
      code: JSON_RPC_CODES.driver,
      message: 'it failed',
      data: { code, engineCode: 'E1', position: 3, detail: 'd', hint: 'h', retryable: true },
    };
    expect(toJsonRpcError(fromJsonRpcError(wire, 'SELECT 1'))).toEqual(wire);
  });

  it('sends a code outside the list, or anything that is not a SuiteError, as an internal error without its text', () => {
    expect(toJsonRpcError(suiteError('EGRESS_DENIED', 'denied'))).toEqual({
      code: JSON_RPC_CODES.internal,
      message: 'denied',
    });
    expect(toJsonRpcError(new Error('/home/me/secret path'))).toEqual({
      code: JSON_RPC_CODES.internal,
      message: 'Internal error',
    });
  });
});
