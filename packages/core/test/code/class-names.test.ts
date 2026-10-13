import * as childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { classmapKeys, classNames } from '../../src/applets/code/class-names';

// code.classNames: Composer's classmap and PSR-4 folders, read as text.

vi.mock('node:child_process', { spy: true });

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
let dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-classes-'));
  dirs.push(dir);
  return dir;
};
const put = (root: string, file: string, text = '<?php') => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
  vi.clearAllMocks();
});

describe('classmapKeys', () => {
  it("reads the classmap array's keys, unescaped", () => {
    const text = `<?php\n$vendorDir = dirname(__DIR__);\nreturn array(\n    'App\\\\Models\\\\User' => $baseDir . '/app/Models/User.php',\n    'Composer\\\\InstalledVersions' => $vendorDir . '/x.php',\n);\n`;
    expect(classmapKeys(text)).toEqual(['App\\Models\\User', 'Composer\\InstalledVersions']);
  });
});

describe('classNames', () => {
  it('lists the classmap and PSR-4 classes, unique and sorted, without running php', async () => {
    const root = temp();
    put(
      root,
      'composer.json',
      JSON.stringify({
        autoload: { 'psr-4': { 'App\\': 'app/', 'Lib\\': ['lib/', 'lib2/'] } },
        'autoload-dev': { 'psr-4': { 'Tests\\': 'tests/', 'Out\\': '../outside/' } },
      }),
    );
    put(
      root,
      'vendor/composer/autoload_classmap.php',
      "<?php return array('Z\\\\Last' => 'x', 'App\\\\Models\\\\User' => 'y');",
    );
    put(root, 'app/Models/User.php');
    put(root, 'app/Http/Kernel.php');
    put(root, 'app/not-a-class.php');
    put(root, 'app/readme.md');
    put(root, 'app/node_modules/X.php');
    put(root, 'lib/A.php');
    put(root, 'lib2/B.php');
    put(root, 'tests/FooTest.php');
    expect(await classNames(root)).toEqual([
      'App\\Http\\Kernel',
      'App\\Models\\User',
      'Lib\\A',
      'Lib\\B',
      'Tests\\FooTest',
      'Z\\Last',
    ]);
    expect(childProcess.spawn).not.toHaveBeenCalled();
    expect(childProcess.execFile).not.toHaveBeenCalled();
  });

  it('gives [] for a folder without Composer files, and for a missing folder', async () => {
    expect(await classNames(temp())).toEqual([]);
    expect(await classNames(path.join(temp(), 'gone'))).toEqual([]);
  });

  it('finds the fixture apps’ classes', async () => {
    expect(await classNames(path.join(FIXTURES, 'laravel'))).toContain('App\\Models\\User');
    expect(await classNames(path.join(FIXTURES, 'plain'))).toContain('Acme\\Greeter');
  });
});
