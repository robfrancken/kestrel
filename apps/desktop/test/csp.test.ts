import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { CSP_PLACEHOLDER, rendererCsp } from '../src/shared/csp';

// The renderer's Content Security Policy (suite principles §3.3): the renderer reaches the network only through the
// core, so connect-src is 'self' (and the dev server's socket in development builds only).

describe('rendererCsp', () => {
  it('is exactly the spec’s policy in a packaged build', () => {
    expect(rendererCsp({ dev: false })).toBe(
      "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self'; " +
        "style-src 'self' 'unsafe-inline'; frame-src 'none'; object-src 'none'",
    );
  });

  it('adds the dev server’s WebSocket in development only', () => {
    expect(rendererCsp({ dev: true })).toBe(
      "default-src 'self'; connect-src 'self' ws://localhost:*; img-src 'self' data: blob:; font-src 'self'; " +
        "style-src 'self' 'unsafe-inline'; frame-src 'none'; object-src 'none'",
    );
    expect(rendererCsp({ dev: false })).not.toContain('ws:');
  });

  it('is filled into the renderer page at build time', () => {
    const html = readFileSync(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
    expect(html).toContain(`content="${CSP_PLACEHOLDER}"`);
    expect(html).not.toContain('connect-src');
  });
});
