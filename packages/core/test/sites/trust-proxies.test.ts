import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { trustProxiesRow } from '#core/applets/sites/checks';
import { trustProxiesCheck } from '#core/applets/sites/health/trust-proxies';

// The trustProxies rung (sites Phase 3 plan §3.4): behind the router's HTTPS or a share's tunnel, Laravel must trust
// the proxy on 127.0.0.1, or it builds http:// URLs. Files only, read without following links; {brand} never edits them.

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function app(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-trust-'));
  folders.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

const LARAVEL_11 = (middleware: string) => `<?php

use Illuminate\\Foundation\\Application;
use Illuminate\\Foundation\\Configuration\\Middleware;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(web: __DIR__.'/../routes/web.php')
    ->withMiddleware(function (Middleware $middleware) {
        ${middleware}
    })
    ->create();
`;

describe('trustProxiesCheck', () => {
  it('Laravel 11: trusts the proxy with at: * or 127.0.0.1, and not without the call', async () => {
    expect(
      await trustProxiesCheck(
        app({ 'bootstrap/app.php': LARAVEL_11("$middleware->trustProxies(at: '*');") }),
      ),
    ).toBe('ok');
    expect(
      await trustProxiesCheck(
        app({ 'bootstrap/app.php': LARAVEL_11("$middleware->trustProxies(at: ['127.0.0.1']);") }),
      ),
    ).toBe('ok');
    expect(
      await trustProxiesCheck(
        app({ 'bootstrap/app.php': LARAVEL_11("$middleware->trustProxies(at: '10.0.0.0/8');") }),
      ),
    ).toBe('notTrusted');
    expect(await trustProxiesCheck(app({ 'bootstrap/app.php': LARAVEL_11('//') }))).toBe('notTrusted');
  });

  it('Laravel 10: reads $proxies in the TrustProxies middleware', async () => {
    const middleware = (proxies: string) =>
      `<?php\nclass TrustProxies extends Middleware\n{\n    protected $proxies${proxies};\n}\n`;
    const bootstrap =
      '<?php\n$app = new Illuminate\\Foundation\\Application($_ENV["APP_BASE_PATH"] ?? dirname(__DIR__));\n';
    expect(
      await trustProxiesCheck(
        app({ 'bootstrap/app.php': bootstrap, 'app/Http/Middleware/TrustProxies.php': middleware(" = '*'") }),
      ),
    ).toBe('ok');
    expect(
      await trustProxiesCheck(
        app({ 'bootstrap/app.php': bootstrap, 'app/Http/Middleware/TrustProxies.php': middleware('') }),
      ),
    ).toBe('notTrusted');
  });

  it('can’t tell from a link, a file it can’t read, or an app it doesn’t recognise', async () => {
    const linked = app({ 'real.php': LARAVEL_11("$middleware->trustProxies(at: '*');") });
    mkdirSync(path.join(linked, 'bootstrap'));
    symlinkSync(path.join(linked, 'real.php'), path.join(linked, 'bootstrap/app.php'));

    expect(await trustProxiesCheck(linked)).toBe('unknown');
    expect(await trustProxiesCheck(app({}))).toBe('unknown');
    expect(await trustProxiesCheck(app({ 'bootstrap/app.php': '<?php // something else' }))).toBe('unknown');
  });
});

describe('trustProxiesCheck on hostile input', () => {
  it('reads a large file without stalling the core', async () => {
    const root = app({
      'bootstrap/app.php': `<?php Application::configure()\n${'->trustProxies('.repeat(20_000)}`,
      'app/Http/Middleware/TrustProxies.php': `<?php protected $proxies${' ='.repeat(100_000)}`,
    });
    const started = Date.now();

    expect(await trustProxiesCheck(root)).not.toBe('ok');
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('the trustProxies rung', () => {
  const laravel = (url: string | null, shared: boolean) => ({
    kind: 'laravel' as const,
    url,
    share: shared ? { state: 'on' as const } : null,
  });

  it('is skipped while the site is plain http and not shared, and for anything but Laravel', () => {
    expect(trustProxiesRow(laravel('http://shop.localhost:8180', false), 'notTrusted').state).toBe('skipped');
    expect(trustProxiesRow({ kind: 'php', url: 'https://shop.test', share: null }, 'notTrusted').state).toBe(
      'skipped',
    );
  });

  it('warns behind https or a share when Laravel doesn’t trust the proxy, with the line to add', () => {
    for (const site of [laravel('https://shop.test', false), laravel('http://shop.localhost:8180', true)]) {
      const row = trustProxiesRow(site, 'notTrusted');
      expect(row).toMatchObject({ id: 'trustProxies', state: 'warning', problem: 'proxiesNotTrusted' });
      expect(row.values).toMatchObject({ snippet: "->trustProxies(at: '127.0.0.1')" });
    }
    expect(trustProxiesRow(laravel('https://shop.test', false), 'ok').state).toBe('ok');
    expect(trustProxiesRow(laravel('https://shop.test', false), 'unknown').state).toBe('skipped');
  });
});
