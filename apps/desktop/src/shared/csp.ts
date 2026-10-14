// The renderer's Content Security Policy (suite principles §3.3). The renderer reaches the network only through the
// core: connect-src is the app itself, plus the Vite dev server's WebSocket (hot reload) in development builds only.
// electron.vite.config.ts writes it into src/renderer/index.html at build time.

/** What index.html's CSP meta tag holds until the build fills it in. */
export const CSP_PLACEHOLDER = '%SUITE_CSP%';

export function rendererCsp(options: { dev: boolean }): string {
  return [
    "default-src 'self'",
    `connect-src 'self'${options.dev ? ' ws://localhost:*' : ''}`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "frame-src 'none'",
    "object-src 'none'",
  ].join('; ');
}
