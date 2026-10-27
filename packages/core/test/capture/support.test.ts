import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { laravelSupport } from '#core/capture/support';

// Capture and snapshot design §4.3 "Versions": the app side records Laravel 10 and later, never under Octane.

let root: string;
const write = (name: string, value: unknown) => writeFileSync(path.join(root, name), JSON.stringify(value));

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'suite-capture-support-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('laravelSupport', () => {
  it('refuses Laravel before 10 and Octane, and allows 10 and later or what the files don’t say', async () => {
    expect(await laravelSupport(root)).toBeNull();
    write('composer.lock', { packages: [{ name: 'laravel/framework', version: 'v9.52.16' }] });
    expect(await laravelSupport(root)).toBe('laravelVersion');
    write('composer.lock', { packages: [{ name: 'laravel/framework', version: 'v11.31.0' }] });
    expect(await laravelSupport(root)).toBeNull();
    write('composer.json', { require: { 'laravel/framework': '^11.0', 'laravel/octane': '^2.0' } });
    expect(await laravelSupport(root)).toBe('longRunning');
    writeFileSync(path.join(root, 'composer.lock'), '{ not json');
    write('composer.json', { require: [] });
    expect(await laravelSupport(root)).toBeNull();
  });
});
