import { afterEach, describe, expect, it, vi } from 'vitest';

import { escapeXml, PNG_MAX_SIDE, svgToPng, tokenColors } from '../svg';

// Images built from database text (WP 5.9's flame graph, WP 5.8's ER diagram): the text is XML-escaped, the PNG is
// drawn from the SVG at a bounded size, and the colours are the theme's tokens.

describe('escapeXml', () => {
  it('escapes the five characters XML gives meaning to', () => {
    expect(escapeXml(`</text><script>alert("x")</script> & 'y'`)).toBe(
      '&lt;/text&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &apos;y&apos;',
    );
  });

  it('drops characters XML 1.0 can’t hold: C0 controls, lone surrogates, U+FFFE and U+FFFF', () => {
    expect(escapeXml('a\u0000b\u001bc\uD800d￾e￿')).toBe('abcde');
  });

  it('keeps tabs, line breaks, other scripts and astral characters', () => {
    expect(escapeXml('a\tb\nc\rd é表🦄')).toBe('a\tb\nc\rd é表🦄');
  });
});

describe('svgToPng', () => {
  let drawn: { width: number; height: number } | null = null;

  /** An image of the given size that decodes at once, and a canvas that records its size. */
  function fakeImage(width: number, height: number, context: object | null = { drawImage: vi.fn() }): void {
    vi.stubGlobal(
      'Image',
      class {
        src = '';
        width = width;
        height = height;
        decode = (): Promise<void> => Promise.resolve();
      },
    );
    const create = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag !== 'canvas') return create(tag);
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => context,
        toDataURL: () => {
          drawn = { width: canvas.width, height: canvas.height };
          return 'data:image/png;base64,iVBORw0KGgo=';
        },
      };
      return canvas as unknown as HTMLCanvasElement;
    }) as typeof document.createElement);
  }

  afterEach(() => {
    drawn = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('draws the SVG at twice its size, and returns the PNG as base64 without the data URL prefix', async () => {
    fakeImage(100, 50);
    expect(await svgToPng('<svg xmlns="http://www.w3.org/2000/svg"/>')).toBe('iVBORw0KGgo=');
    expect(drawn).toEqual({ width: 200, height: 100 });
  });

  it('scales a wide image down to the widest PNG', async () => {
    fakeImage(10_000, 100);
    await svgToPng('<svg/>');
    expect(drawn).toEqual({ width: PNG_MAX_SIDE, height: 82 });
  });

  it('scales a tall image down to the tallest PNG', async () => {
    fakeImage(100, 20_000);
    await svgToPng('<svg/>');
    expect(drawn).toEqual({ width: 41, height: PNG_MAX_SIDE });
  });

  it('takes a smaller scale and bounds', async () => {
    fakeImage(1_000, 500);
    await svgToPng('<svg/>', 1, 400);
    expect(drawn).toEqual({ width: 400, height: 200 });
  });

  it('fails when there is no canvas to draw on', async () => {
    fakeImage(10, 10, null);
    await expect(svgToPng('<svg/>')).rejects.toThrow(/canvas/);
  });
});

describe('tokenColors', () => {
  afterEach(() => {
    document.documentElement.style.removeProperty('--test-ink');
  });

  it('reads each token on the root, trimmed, and falls back for one the document doesn’t define', () => {
    document.documentElement.style.setProperty('--test-ink', ' #111113 ');
    const colors = tokenColors(
      { ink: '--test-ink', paper: '--test-paper' },
      { ink: 'currentColor', paper: 'none' },
    );
    expect(colors).toEqual({ ink: '#111113', paper: 'none' });
  });
});
