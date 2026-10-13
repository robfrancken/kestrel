import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { withLock } from '../src/lock.js';

const freshLock = () => path.join(mkdtempSync(path.join(tmpdir(), 'suite-lock-')), 'lock');

describe('withLock', () => {
  it('runs the callback, returns its result and releases the lock', async () => {
    const lock = freshLock();
    await expect(withLock(lock, () => 42)).resolves.toBe(42);
    expect(existsSync(lock)).toBe(false);
  });

  it('releases the lock when the callback throws', async () => {
    const lock = freshLock();
    await expect(withLock(lock, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(existsSync(lock)).toBe(false);
  });

  it('makes a second caller wait for the first', async () => {
    const lock = freshLock();
    /** @type {string[]} */
    const events = [];
    const first = withLock(lock, async () => {
      events.push('first:start');
      await new Promise((resolve) => setTimeout(resolve, 50));
      events.push('first:end');
    });
    const second = withLock(
      lock,
      () => {
        events.push('second');
      },
      { pollMs: 10 },
    );
    await Promise.all([first, second]);
    expect(events).toEqual(['first:start', 'first:end', 'second']);
  });

  it('gives up after the timeout while another holder is active', async () => {
    const lock = freshLock();
    mkdirSync(lock);
    await expect(withLock(lock, () => 1, { timeoutMs: 30, pollMs: 10 })).rejects.toThrow(/Timed out waiting/);
  });

  it('takes over a stale lock left by a crashed command', async () => {
    const lock = freshLock();
    mkdirSync(lock);
    const later = () => Date.now() + 60 * 60_000;
    await expect(withLock(lock, () => 'took over', { now: later })).resolves.toBe('took over');
  });
});
