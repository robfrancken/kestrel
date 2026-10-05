import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { coreArgs, parseCoreArgs } from '../src/main/core-args';

describe('core arguments', () => {
  it('round-trips the paths and the log level the core is forked with', () => {
    const argv = coreArgs({ dataDir: '/data/x', logLevel: 'debug', mainLogFile: '/data/x/logs/main.log' });
    expect(parseCoreArgs(['node', 'core.js', ...argv], {})).toEqual({
      dataDir: path.resolve('/data/x'),
      logLevel: 'debug',
      mainLogFile: path.resolve('/data/x/logs/main.log'),
    });
  });

  it('falls back to SUITE_DATA_DIR and info, and ignores an unknown level', () => {
    expect(parseCoreArgs(['--log-level=loud'], { SUITE_DATA_DIR: '/env/dir' })).toEqual({
      dataDir: path.resolve('/env/dir'),
      logLevel: 'info',
      mainLogFile: null,
    });
  });
});
