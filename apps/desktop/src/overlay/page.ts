// The review window's overlay page (review Phase 3 plan §3.2.2), the only {brand} page in a review window: the mock-up
// and, for Difference, a capture of the site under it to blend with (a separate window can't blend with another), no
// script, and a CSP that loads nothing but data: images. Main loads it as a data: URL from this bundled text, so it
// is the same page in development and in a packaged build, and never comes from the dev server or the disk.

export const OVERLAY_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

const PAGE = [
  '<!doctype html>',
  '<html>',
  '<head>',
  '<meta charset="utf-8">',
  `<meta http-equiv="Content-Security-Policy" content="${OVERLAY_CSP}">`,
  '<style>',
  'html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; }',
  'img { position: absolute; left: 0; top: 0; pointer-events: none; user-select: none; }',
  'img:not([src]) { display: none; }',
  '#backdrop { width: 100%; height: 100%; }',
  'body:not(.difference) #backdrop { display: none; }',
  'body.difference #overlay { mix-blend-mode: difference; }',
  'body.hidden img { visibility: hidden; }',
  '</style>',
  '</head>',
  '<body><img id="backdrop" alt=""><img id="overlay" alt=""></body>',
  '</html>',
].join('\n');

export const OVERLAY_URL = `data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`;
