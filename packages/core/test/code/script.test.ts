import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { loaderOptionsFor } from '#core/applets/code/levels';
import { buildScript, CODE_RUN_LIMITS, newMarker, type LoaderOptions } from '#core/applets/code/script';

const source = (file: string) =>
  readFileSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url)), 'utf8').replace(
    /^\s*<\?php\b/,
    '',
  );
const loaderSource = source('applets/code/loader/loader.php');
// WP 13.20c: the query facts the loader shares with the capture hook, evaluated with it.
const factsSource = source('capture/php/query-facts.php');

// Run-code design §3.2 and §10: the script piped to php.

const options = (extra: Partial<LoaderOptions> = {}): LoaderOptions => ({
  marker: newMarker(),
  root: '/var/www/app',
  level: 'dryRun',
  expectWrites: null,
  rollbackOptional: false,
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

  it('checks the PHP version first, then evals the query facts and the loader once, then calls run', () => {
    const script = buildScript(code, options());
    const lines = script.split('\n');
    expect(lines[0]).toBe('<?php');
    expect(lines[1]).toMatch(/^if \(PHP_VERSION_ID < 80100\)/);
    expect(lines[1]).toContain('phpTooOld');
    expect(lines[2]).toMatch(/^eval\(base64_decode\('/);
    expect(lines[3]).toMatch(/^\\SuiteCode\\run\(base64_decode\('/);
    const [loader, ...rest] = decodedCalls(script);
    expect(loader).toBe(`${factsSource}\n${loaderSource}`);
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

  it('round-trips an Apply’s level and expected writes', () => {
    const writes = [
      { connection: 'mysql', operation: 'delete' as const, table: 'shop.users', statements: 1, rows: null },
    ];
    const opts = options(loaderOptionsFor('apply', writes));
    expect(JSON.parse(decodedCalls(buildScript('1', opts))[2] ?? '')).toMatchObject({
      level: 'apply',
      expectWrites: writes,
    });
  });

  it('puts the marker in the version check', () => {
    const opts = options();
    expect(buildScript('1', opts).split('\n')[1]).toContain(opts.marker);
  });

  it('refuses a marker that is not 32 hex characters', () => {
    expect(() => buildScript('1', options({ marker: "x'); evil(); //" }))).toThrow();
  });
});

// Query-lens design §5.1: what each level asks of the loader.
describe('loaderOptionsFor', () => {
  it('passes expected writes only to an Apply', () => {
    const writes = [
      { connection: 'sqlite', operation: 'update' as const, table: 'users', statements: 2, rows: 3 },
    ];
    expect(loaderOptionsFor('apply', writes)).toEqual({
      level: 'apply',
      expectWrites: writes,
      rollbackOptional: false,
    });
    for (const level of ['readOnly', 'dryRun', 'write'] as const)
      expect(loaderOptionsFor(level, writes)).toEqual({ level, expectWrites: null, rollbackOptional: false });
  });

  it('makes rollback optional only for a Dry run from the old rollback flag', () => {
    expect(loaderOptionsFor('dryRun', null, true)).toMatchObject({ rollbackOptional: true });
    for (const level of ['readOnly', 'write'] as const)
      expect(loaderOptionsFor(level, null, true)).toMatchObject({ rollbackOptional: false });
    expect(loaderOptionsFor('apply', [], true)).toMatchObject({ rollbackOptional: false });
  });

  it('refuses an Apply without expected writes', () => {
    expect(() => loaderOptionsFor('apply', null)).toThrow();
  });
});
