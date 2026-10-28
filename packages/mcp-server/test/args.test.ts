import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fallbackRoot, parseArgs } from '../src/args';

describe('parseArgs', () => {
  it('takes --data-dir and --project', () => {
    expect(parseArgs(['--data-dir', '/d', '--project', '/p'], '/w')).toEqual({
      dataDir: '/d',
      project: '/p',
    });
    expect(parseArgs(['--data-dir=/d'], '/w')).toEqual({ dataDir: '/d', project: null });
  });

  it('resolves relative paths against the working directory', () => {
    expect(parseArgs(['--data-dir', 'data', '--project', '../p'], '/w/x')).toEqual({
      dataDir: resolve('/w/x', 'data'),
      project: resolve('/w/x', '../p'),
    });
  });

  it('needs --data-dir', () => {
    expect(() => parseArgs([], '/w')).toThrow(/--data-dir/);
  });

  // Review of #425, item 4: bridge.json is read from the data folder, which must be on this machine.
  it('refuses a data folder on a network share or behind a device path', () => {
    for (const dataDir of [
      '\\\\server\\share\\suite',
      '//server/share/suite',
      '\\\\?\\C:\\suite',
      '\\\\.\\C:\\suite',
    ])
      expect(() => parseArgs(['--data-dir', dataDir], 'C:\\w', 'win32'), dataDir).toThrow(
        /--data-dir must be a local folder/,
      );
    // A relative one under a working directory on a share is refused too.
    expect(() => parseArgs(['--data-dir', 'suite'], '\\\\server\\share', 'win32')).toThrow(/local folder/);
    expect(parseArgs(['--data-dir', 'D:\\data'], 'C:\\w', 'win32').dataDir).toBe('D:\\data');
    expect(parseArgs(['--data-dir', 'data'], 'C:\\w', 'win32').dataDir).toBe('C:\\w\\data');
  });

  it('refuses an argument it does not know', () => {
    expect(() => parseArgs(['--data-dir', '/d', '--token', 'x'], '/w')).toThrow();
    expect(() => parseArgs(['--data-dir', '/d', 'extra'], '/w')).toThrow();
  });
});

// Plan §3.1.5 and Q4: the client's roots come first (server.test.ts); without them, this order.
describe('fallbackRoot', () => {
  it('--project wins over CLAUDE_PROJECT_DIR, which wins over the working directory', () => {
    expect(fallbackRoot({ project: '/p' }, { CLAUDE_PROJECT_DIR: '/c' }, '/w')).toBe('/p');
    expect(fallbackRoot({ project: null }, { CLAUDE_PROJECT_DIR: '/c' }, '/w')).toBe('/c');
    expect(fallbackRoot({ project: null }, {}, '/w')).toBe('/w');
  });

  it('ignores a CLAUDE_PROJECT_DIR that is empty or relative', () => {
    expect(fallbackRoot({ project: null }, { CLAUDE_PROJECT_DIR: '' }, '/w')).toBe('/w');
    expect(fallbackRoot({ project: null }, { CLAUDE_PROJECT_DIR: 'rel' }, '/w')).toBe('/w');
  });
});
