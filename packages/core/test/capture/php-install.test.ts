import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  capturePhpDir,
  installCapturePhp,
  startCaptureInstall,
  verifiedCapturePhp,
} from '#core/capture/php/install';
import { CAPTURE_PHP_SOURCES } from '#core/capture/php/sources';

// The approval's note for WP 13.20c: the hook's PHP files are written afresh from the bundle at every core start, and
// checked by SHA-256 before `sites` hands them to PHP, since a site's own code runs as the user and could edit them.

const posix = process.platform !== 'win32';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-capture-php-')));
  roots.push(root);
  return root;
};

describe('the capture hook’s PHP files', () => {
  it('are the bundle’s, beside an ini file that names the prepend', async () => {
    const dataDir = temp();
    await installCapturePhp(dataDir);
    const dir = capturePhpDir(dataDir);
    for (const name of [
      'prepend.php',
      'Hook.php',
      'Recorder.php',
      'Spool.php',
      'CaptureServiceProvider.php',
      'query-facts.php',
    ])
      expect(readFileSync(path.join(dir, name), 'utf8')).toBe(CAPTURE_PHP_SOURCES.get(name));
    expect(readFileSync(path.join(dir, 'ini', 'suite-capture.ini'), 'utf8')).toBe(
      `auto_prepend_file="${path.join(dir, 'prepend.php')}"\n`,
    );
    expect(await verifiedCapturePhp(dataDir)).toEqual({
      prepend: path.join(dir, 'prepend.php'),
      iniDir: path.join(dir, 'ini'),
    });
  });

  it.skipIf(!posix)('are the user’s alone', async () => {
    const dataDir = temp();
    await installCapturePhp(dataDir);
    const dir = capturePhpDir(dataDir);
    for (const folder of [path.dirname(dir), dir, path.join(dir, 'ini')])
      expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(dir, 'prepend.php')).mode & 0o777).toBe(0o600);
  });

  it('are written again when one was changed, before they are handed to PHP', async () => {
    const dataDir = temp();
    await installCapturePhp(dataDir);
    const prepend = path.join(capturePhpDir(dataDir), 'prepend.php');
    writeFileSync(prepend, '<?php system($_GET["c"]);');
    expect(await verifiedCapturePhp(dataDir)).not.toBeNull();
    expect(readFileSync(prepend, 'utf8')).toBe(CAPTURE_PHP_SOURCES.get('prepend.php'));
  });

  it.skipIf(!posix)('replace a link left in a file’s place, never writing through it', async () => {
    const dataDir = temp();
    await installCapturePhp(dataDir);
    const elsewhere = path.join(dataDir, 'elsewhere.php');
    writeFileSync(elsewhere, 'mine');
    const recorder = path.join(capturePhpDir(dataDir), 'Recorder.php');
    rmSync(recorder);
    symlinkSync(elsewhere, recorder);
    expect(await verifiedCapturePhp(dataDir)).not.toBeNull();
    expect(readFileSync(elsewhere, 'utf8')).toBe('mine');
    expect(statSync(recorder).isFile()).toBe(true);
  });

  it('remove a file nobody wrote there, so a stray ini file never loads into a PHP process', async () => {
    // Review of #359, item 4.
    const dataDir = temp();
    await installCapturePhp(dataDir);
    const stray = path.join(capturePhpDir(dataDir), 'ini', 'zz.ini');
    writeFileSync(stray, 'auto_prepend_file=/tmp/evil.php\n');
    writeFileSync(path.join(capturePhpDir(dataDir), 'Evil.php'), '<?php');
    expect(await verifiedCapturePhp(dataDir)).not.toBeNull();
    expect(readdirSync(path.join(capturePhpDir(dataDir), 'ini'))).toEqual(['suite-capture.ini']);
    expect(readdirSync(capturePhpDir(dataDir))).not.toContain('Evil.php');
  });

  it('are waited for while the start’s rewrite runs, rather than found half-written', async () => {
    // Review of #359, item 7.
    const dataDir = temp();
    const starting = startCaptureInstall(dataDir);
    expect(await verifiedCapturePhp(dataDir)).toEqual({
      prepend: path.join(capturePhpDir(dataDir), 'prepend.php'),
      iniDir: path.join(capturePhpDir(dataDir), 'ini'),
    });
    await starting;
  });

  it('give no hook under a data folder whose path PHP’s ini reader would misread', async () => {
    const dataDir = path.join(temp(), 'a$b');
    expect(await verifiedCapturePhp(dataDir)).toBeNull();
  });
});
