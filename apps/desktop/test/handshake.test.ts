import { describe, expect, it } from 'vitest';

import { isPing, isPong, isWindowPortMessage } from '../src/shared/handshake';

describe('handshake message guards', () => {
  it('recognises a ping', () => {
    expect(isPing({ type: 'ping' })).toBe(true);
    expect(isPing({ type: 'pong' })).toBe(false);
    expect(isPing(null)).toBe(false);
    expect(isPing('ping')).toBe(false);
  });

  it('recognises a complete pong only', () => {
    expect(isPong({ type: 'pong', core: '@freetable/core', sqlite: 'ok 3.50.0' })).toBe(true);
    expect(isPong({ type: 'pong', core: '@freetable/core' })).toBe(false);
    expect(isPong({ type: 'pong', core: 1, sqlite: 'ok' })).toBe(false);
  });

  it('recognises the window-port hand-over', () => {
    expect(isWindowPortMessage({ type: 'window-port' })).toBe(true);
    expect(isWindowPortMessage({ type: 'other' })).toBe(false);
  });
});
