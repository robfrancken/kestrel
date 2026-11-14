import { describe, expect, it, vi } from 'vitest';

import { renameRetrying } from '#core/util/install';

// The last step of an install (WP 5.2 PR 2, plan §3.4 step 6): one rename moves the unpacked folder into place. On
// Windows a virus scanner or the indexer can hold a file just written, so EPERM and EBUSY are tried again, up to five
// times over about 2 s; anywhere else, and for any other error, the first failure stands.

const busy = (code: string) => Object.assign(new Error(code), { code });

describe('renameRetrying', () => {
  it('on Windows, retries EPERM and EBUSY, then succeeds', async () => {
    const rename = vi
      .fn<(from: string, to: string) => Promise<void>>()
      .mockRejectedValueOnce(busy('EPERM'))
      .mockRejectedValueOnce(busy('EBUSY'))
      .mockResolvedValueOnce(undefined);
    await renameRetrying('a', 'b', { platform: 'win32', rename, sleep: () => Promise.resolve() });
    expect(rename).toHaveBeenCalledTimes(3);
  });

  // Review of #491 item 3: another install that landed first ends the retries at once.
  it('on Windows, stops retrying as soon as `landed` says another install put it there', async () => {
    const rename = vi.fn<(from: string, to: string) => Promise<void>>().mockRejectedValue(busy('EPERM'));
    const sleep = vi.fn(() => Promise.resolve());
    await expect(
      renameRetrying('a', 'b', { platform: 'win32', rename, sleep, landed: () => Promise.resolve(true) }),
    ).rejects.toMatchObject({ code: 'EPERM' });
    expect(rename).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('on Windows, gives up after five tries with the last error, waiting about 2 s in all', async () => {
    const rename = vi.fn<(from: string, to: string) => Promise<void>>().mockRejectedValue(busy('EPERM'));
    const waits: number[] = [];
    const sleep = (ms: number) => {
      waits.push(ms);
      return Promise.resolve();
    };
    await expect(renameRetrying('a', 'b', { platform: 'win32', rename, sleep })).rejects.toMatchObject({
      code: 'EPERM',
    });
    expect(rename).toHaveBeenCalledTimes(5);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThanOrEqual(1500);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(2500);
  });

  it('elsewhere, or for another error, the first failure stands', async () => {
    for (const [platform, code] of [
      ['linux', 'EPERM'],
      ['darwin', 'EBUSY'],
      ['win32', 'ENOENT'],
    ] as const) {
      const rename = vi.fn<(from: string, to: string) => Promise<void>>().mockRejectedValue(busy(code));
      await expect(
        renameRetrying('a', 'b', { platform, rename, sleep: () => Promise.resolve() }),
      ).rejects.toMatchObject({
        code,
      });
      expect(rename).toHaveBeenCalledTimes(1);
    }
  });
});
