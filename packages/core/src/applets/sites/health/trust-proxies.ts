import path from 'node:path';

import { readSource } from '../recipe/import/source';

// The trustProxies rung (sites Phase 3 plan §3.4): behind the router's HTTPS or a share's tunnel, a Laravel app must
// trust the proxy on 127.0.0.1, or it builds http:// URLs and refuses its own forms. Laravel 11 says so in
// bootstrap/app.php (`->trustProxies(at: …)`), older apps in the TrustProxies middleware's `$proxies`. Files only,
// each a regular file of at most 1 MB read without following a link; {brand} never edits them.

export type TrustProxies = 'ok' | 'notTrusted' | 'unknown';

/** Whether a trusted-proxies value covers 127.0.0.1: `'*'`, or a list or string naming it. */
const coversLoopback = (value: string): boolean => /['"]\*\*?['"]/.test(value) || value.includes('127.0.0.1');

export async function trustProxiesCheck(root: string): Promise<TrustProxies> {
  const bootstrap = await readSource(path.join(root, 'bootstrap', 'app.php'));
  if (bootstrap.state === 'skipped') return 'unknown';
  if (bootstrap.state === 'ok') {
    const call = /->\s*trustProxies\s*\(([^;]*)\)\s*;/.exec(bootstrap.value);
    if (call) {
      const at = /\bat\s*:\s*(\[[^\]]*\]|'[^']*'|"[^"]*")/.exec(call[1] ?? '')?.[1];
      return at !== undefined && coversLoopback(at) ? 'ok' : 'notTrusted';
    }
  }
  const middleware = await readSource(path.join(root, 'app', 'Http', 'Middleware', 'TrustProxies.php'));
  if (middleware.state === 'skipped') return 'unknown';
  if (middleware.state === 'ok') {
    const proxies = /protected\s+\$proxies\s*(?:=\s*([^;]+))?;/.exec(middleware.value);
    if (proxies) return coversLoopback(proxies[1] ?? '') ? 'ok' : 'notTrusted';
  }
  // Laravel 11 trusts no proxy unless bootstrap/app.php says so.
  return bootstrap.state === 'ok' && bootstrap.value.includes('Application::configure(')
    ? 'notTrusted'
    : 'unknown';
}
