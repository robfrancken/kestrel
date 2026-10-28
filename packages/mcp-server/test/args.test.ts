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
