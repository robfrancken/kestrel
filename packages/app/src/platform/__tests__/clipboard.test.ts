import type { PreloadApi } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBrowserPlatform, createElectronPlatform } from '../index';

// The clipboard in both platforms (spec 02 §9.3): text, and since WP 5.8 a PNG image (copy a diagram as an image).
// Main allows `clipboard-sanitized-write` from the app's own windows, so the renderer's Clipboard API works there too.

const write = vi.fn<(items: unknown[]) => Promise<void>>(() => Promise.resolve());
const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());

class FakeClipboardItem {
  constructor(readonly items: Record<string, Blob>) {}
}

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    value: { write, writeText, readText: () => Promise.resolve('') },
    configurable: true,
  });
  vi.stubGlobal('ClipboardItem', FakeClipboardItem);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const platforms = {
  browser: () => createBrowserPlatform(),
  electron: () => createElectronPlatform({ platform: 'darwin', windowId: 'w1' } as unknown as PreloadApi),
};

describe.each(Object.entries(platforms))('the %s clipboard', (_name, create) => {
  it('puts a PNG on the clipboard as one image/png item', async () => {
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
    await create().clipboard.writeImage(png);
    expect(write).toHaveBeenCalledTimes(1);
    const [items] = write.mock.calls[0] ?? [];
    expect(items).toHaveLength(1);
    expect((items?.[0] as FakeClipboardItem).items).toEqual({ 'image/png': png });
  });

  it('still writes text', async () => {
    await create().clipboard.writeText('erDiagram');
    expect(writeText).toHaveBeenCalledWith('erDiagram');
  });
});
