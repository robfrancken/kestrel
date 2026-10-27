import path from 'node:path';

import { readSource } from '../recipe/import/source';

// The trustProxies rung (sites Phase 3 plan §3.4): behind the router's HTTPS or a share's tunnel, a Laravel app must
// trust the proxy on 127.0.0.1, or it builds http:// URLs and refuses its own forms. Laravel 11 says so in
// bootstrap/app.php (`->trustProxies(at: …)`), older apps in the TrustProxies middleware's `$proxies`. Files only,
// each a regular file of at most 1 MB read without following a link; {brand} never edits them.

export type TrustProxies = 'ok' | 'notTrusted' | 'unknown';

/** Whether a trusted-proxies value covers 127.0.0.1: `'*'`, or a list or string naming it. */
const coversLoopback = (value: string): boolean => /['"]\*\*?['"]/.test(value) || value.includes('127.0.0.1');

/** How far after a match its arguments are read: a call or a property is far shorter. */
const WINDOW = 4096;

/** The text of a call's or an assignment's arguments, up to the first `;`, read in a bounded window after `at`. */
function upToSemicolon(text: string, at: number): string | null {
  const window = text.slice(at, at + WINDOW);
  const end = window.indexOf(';');
  return end === -1 ? null : window.slice(0, end);
}

/** Laravel 11's `->trustProxies(at: …)`: whether its `at` covers 127.0.0.1; null without the call. */
function trustProxiesCall(text: string): boolean | null {
  // Linear: one fixed pattern found, then its arguments read in a bounded window (a 1 MB file stays fast).
  const call = /->\s{0,64}trustProxies\s{0,64}\(/.exec(text);
  if (call === null) return null;
  const args = upToSemicolon(text, call.index + call[0].length);
  if (args === null) return false;
  const at = /\bat\s{0,64}:\s{0,64}(\[[^\]]{0,2048}\]|'[^']{0,2048}'|"[^"]{0,2048}")/.exec(args)?.[1];
  return at !== undefined && coversLoopback(at);
}

/** The TrustProxies middleware's `$proxies`: whether it covers 127.0.0.1; null without the property. */
function proxiesProperty(text: string): boolean | null {
  const property = /protected\s{1,64}\$proxies\b/.exec(text);
  if (property === null) return null;
  const rest = upToSemicolon(text, property.index + property[0].length) ?? '';
  const value = /^\s{0,64}=([^;]{0,4096})$/.exec(rest)?.[1];
  return value !== undefined && coversLoopback(value);
}

export async function trustProxiesCheck(root: string): Promise<TrustProxies> {
  const bootstrap = await readSource(path.join(root, 'bootstrap', 'app.php'));
  if (bootstrap.state === 'skipped') return 'unknown';
  if (bootstrap.state === 'ok') {
    const called = trustProxiesCall(bootstrap.value);
    if (called !== null) return called ? 'ok' : 'notTrusted';
  }
  const middleware = await readSource(path.join(root, 'app', 'Http', 'Middleware', 'TrustProxies.php'));
  if (middleware.state === 'skipped') return 'unknown';
  if (middleware.state === 'ok') {
    const covered = proxiesProperty(middleware.value);
    if (covered !== null) return covered ? 'ok' : 'notTrusted';
  }
  // Laravel 11 trusts no proxy unless bootstrap/app.php says so.
  return bootstrap.state === 'ok' && bootstrap.value.includes('Application::configure(')
    ? 'notTrusted'
    : 'unknown';
}
