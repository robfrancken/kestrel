import {
  SQL_FILE_GRANT_MESSAGE as CORE_SQL_FILE_GRANT_MESSAGE,
  SQL_FILE_GRANT_PATHS_MAX as CORE_SQL_FILE_GRANT_PATHS_MAX,
  SQL_FILE_GRANT_RESULT_MESSAGE as CORE_SQL_FILE_GRANT_RESULT_MESSAGE,
  WINDOW_PORT_MESSAGE as CORE_WINDOW_PORT_MESSAGE,
} from '@suite/core';
import { describe, expect, it } from 'vitest';

import {
  SQL_FILE_GRANT_MESSAGE,
  SQL_FILE_GRANT_PATHS_MAX,
  SQL_FILE_GRANT_RESULT_MESSAGE,
  WINDOW_PORT_MESSAGE,
} from '../src/shared/handshake';

describe('window-port hand-over', () => {
  it('uses the message type the core listens for', () => {
    expect(WINDOW_PORT_MESSAGE).toBe(CORE_WINDOW_PORT_MESSAGE);
  });
});

describe('SQL file grants (ROB-89)', () => {
  it('use the message types and batch size the core listens for and answers with', () => {
    expect(SQL_FILE_GRANT_MESSAGE).toBe(CORE_SQL_FILE_GRANT_MESSAGE);
    expect(SQL_FILE_GRANT_RESULT_MESSAGE).toBe(CORE_SQL_FILE_GRANT_RESULT_MESSAGE);
    expect(SQL_FILE_GRANT_PATHS_MAX).toBe(CORE_SQL_FILE_GRANT_PATHS_MAX);
  });
});
