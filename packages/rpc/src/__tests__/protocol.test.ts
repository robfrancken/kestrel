import { describe, expect, it } from 'vitest';

import { parseRpcMessage } from '../protocol';

describe('parseRpcMessage', () => {
  it.each([
    { t: 'hello', contractVersion: '1.0.0', role: 'client' },
    { t: 'hello', contractVersion: '1.0.0', role: 'server', windowId: 'w1' },
    { t: 'req', id: 1, method: 'drivers.list', params: undefined },
    { t: 'res', id: 1, ok: true, result: [1, 2] },
    { t: 'res', id: 1, ok: false, error: { code: 'NOT_FOUND', message: 'gone', retryable: false } },
    { t: 'cancel', id: 7 },
    { t: 'evt', event: 'console.entry', payload: { text: 'hi' } },
  ])('accepts %o', (message) => {
    expect(parseRpcMessage(message)).toEqual(message);
  });

  it.each([
    null,
    'hello',
    42,
    {},
    { t: 'nope' },
    { t: 'hello', contractVersion: 1, role: 'client' },
    { t: 'hello', contractVersion: '1.0.0', role: 'admin' },
    { t: 'hello', contractVersion: '1.0.0', role: 'client', windowId: 3 },
    { t: 'req', id: 1.5, method: 'x' },
    { t: 'req', id: 1 },
    { t: 'res', id: 1, ok: 'yes', result: 1 },
    { t: 'res', id: 1, ok: false, error: { code: 'MADE_UP', message: 'x', retryable: false } },
    { t: 'res', id: 1, ok: false, error: 'boom' },
    { t: 'cancel' },
    { t: 'evt', payload: 1 },
    { type: 'window-port', windowId: 'w1' },
  ])('rejects %o', (message) => {
    expect(parseRpcMessage(message)).toBeNull();
  });

  it('keeps only the protocol fields', () => {
    expect(parseRpcMessage({ t: 'cancel', id: 1, extra: true })).toEqual({ t: 'cancel', id: 1 });
  });
});
