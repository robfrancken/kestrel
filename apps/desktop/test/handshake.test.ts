import {
  FILE_GRANT_ACCESS as CORE_FILE_GRANT_ACCESS,
  FILE_GRANT_MESSAGE as CORE_FILE_GRANT_MESSAGE,
  FILE_GRANT_PATHS_MAX as CORE_FILE_GRANT_PATHS_MAX,
  FILE_GRANT_RESULT_MESSAGE as CORE_FILE_GRANT_RESULT_MESSAGE,
  WINDOW_PORT_MESSAGE as CORE_WINDOW_PORT_MESSAGE,
} from '@suite/core';
import { describe, expect, it } from 'vitest';

import {
  FILE_GRANT_ACCESS,
  FILE_GRANT_MESSAGE,
  FILE_GRANT_PATHS_MAX,
  FILE_GRANT_RESULT_MESSAGE,
  WINDOW_PORT_MESSAGE,
} from '../src/shared/handshake';

describe('window-port hand-over', () => {
  it('uses the message type the core listens for', () => {
    expect(WINDOW_PORT_MESSAGE).toBe(CORE_WINDOW_PORT_MESSAGE);
  });
});

describe('file grants (ROB-89, ROB-99)', () => {
  it('use the message types, kinds and batch size the core listens for and answers with', () => {
    expect(FILE_GRANT_MESSAGE).toBe(CORE_FILE_GRANT_MESSAGE);
    expect(FILE_GRANT_RESULT_MESSAGE).toBe(CORE_FILE_GRANT_RESULT_MESSAGE);
    expect(FILE_GRANT_ACCESS).toEqual(CORE_FILE_GRANT_ACCESS);
    expect(FILE_GRANT_PATHS_MAX).toBe(CORE_FILE_GRANT_PATHS_MAX);
  });
});
