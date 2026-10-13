import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { buildScript, CODE_RUN_LIMITS, newMarker, type LoaderOptions } from '../../src/applets/code/script';

const loaderSource = readFileSync(
  fileURLToPath(new URL('../../src/applets/code/loader/loader.php', import.meta.url)),
  'utf8',
);

// Run-code design §3.2 and §10: the script piped to php.

const options = (extra: Partial<LoaderOptions> = {}): LoaderOptions => ({
  marker: newMarker(),
  root: '/var/www/app',
  rollback: true,
  limits: CODE_RUN_LIMITS,
  timeoutSeconds: 30,
  scratchpadName: 'users',
  ...extra,
});

const b64 = (text: string) => Buffer.from(text).toString('base64');
const decodedCalls = (script: string) =>
  [...script.matchAll(/base64_decode\('([^']*)'\)/g)].map((m) =>
    Buffer.from(m[1] ?? '', 'base64').toString(),
  );

describe('newMarker', () => {
  it('is 32 hex characters, fresh each time', () => {
    const marker = newMarker();
    expect(marker).toMatch(/^[0-9a-f]{32}$/);
    expect(newMarker()).not.toBe(marker);
  });
});

describe('buildScript', () => {
  const code = "<?php\necho 'hi'; ?>'); system('x'); //";

  it('checks the PHP version first, then evals the loader once, then calls run', () => {
    const script = buildScript(code, options());
    const lines = script.split('\n');
    expect(lines[0]).toBe('<?php');
    expect(lines[1]).toMatch(/^if \(PHP_VERSION_ID < 80100\)/);
    expect(lines[1]).toContain('phpTooOld');
    expect(lines[2]).toMatch(/^eval\(base64_decode\('/);
    expect(lines[3]).toMatch(/^\\SuiteCode\\run\(base64_decode\('/);
    const [loader, ...rest] = decodedCalls(script);
    expect(loader).toBe(loaderSource.replace(/^\s*<\?php\b/, ''));
    expect(rest).not.toContain(loader);
  });

  it('carries the code only as base64', () => {
    const script = buildScript(code, options());
    expect(script).not.toContain("system('x')");
    expect(script).toContain(b64(code));
    expect(decodedCalls(script)[1]).toBe(code);
  });

  it('round-trips the options as JSON', () => {
    const opts = options({ root: null, scratchpadName: 'é "quoted"' });
    expect(JSON.parse(decodedCalls(buildScript('1', opts))[2] ?? '')).toEqual(opts);
  });

  it('puts the marker in the version check', () => {
    const opts = options();
    expect(buildScript('1', opts).split('\n')[1]).toContain(opts.marker);
  });

  it('refuses a marker that is not 32 hex characters', () => {
    expect(() => buildScript('1', options({ marker: "x'); evil(); //" }))).toThrow();
  });
});
