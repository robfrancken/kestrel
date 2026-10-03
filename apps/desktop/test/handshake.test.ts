import { WINDOW_PORT_MESSAGE as CORE_WINDOW_PORT_MESSAGE } from '@freetable/core';
import { describe, expect, it } from 'vitest';

import { WINDOW_PORT_MESSAGE } from '../src/shared/handshake';

describe('window-port hand-over', () => {
  it('uses the message type the core listens for', () => {
    expect(WINDOW_PORT_MESSAGE).toBe(CORE_WINDOW_PORT_MESSAGE);
  });
});
