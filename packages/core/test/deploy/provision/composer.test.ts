import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { ServerOperation } from '@suite/contracts';
import { afterAll, describe, expect, it } from 'vitest';

import { provision, PROVISION_MODULE_CHECKS } from '#core/applets/deploy/changes/areas/provision';
import {
  checkOperations,
  COMPOSER_SETUP,
  COMPOSER_SIG,
  COMPOSER_VERIFY,
} from '#core/applets/deploy/changes/script';
import { asOperations, described, facts, probe, profile, server } from './fixtures';

// Composer (deploy Phase 3 plan §1.2 item 9, §3.4, Q4; review focus 6): the official installer and its signature,
// each from its one URL into root's 0700 staging folder, the installer's SHA-384 checked against the signature before
// it runs, then the staging files removed. The engine refuses any other order (review of #318).

const exe = brand.executableName;
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const plan = () =>
  provision.plan({
    request: { area: 'provision', step: 'composer' },
    server,
    probe,
    privilege: 'root',
    environment: null,
    appUser: null,
    live: new Map(),
  });

const command = (...argv: string[]): ServerOperation => ({
  kind: 'command',
  argv,
  sudo: false,
  why: 'other',
});
const curl = (to: string, url: string) =>
  command('curl', '-fsSL', '--proto', '=https', '--tlsv1.2', '--max-time', '120', '-o', to, url);
const SETUP = curl(COMPOSER_SETUP, 'https://getcomposer.org/installer');
const SIG = curl(COMPOSER_SIG, 'https://composer.github.io/installer.sig');
const VERIFY = command('php', '-r', COMPOSER_VERIFY, '--', COMPOSER_SETUP, COMPOSER_SIG);
const INSTALL = command(
  'php',
  COMPOSER_SETUP,
  '--quiet',
  '--install-dir=/usr/local/bin',
  '--filename=composer',
);

describe('the composer step', () => {
  it('downloads, checks, runs and removes the installer in that order, from its two URLs only', () => {
    const planned = plan();
    expect(described(planned.operations)).toEqual([
      `install -d -m 0700 -- /var/lib/${exe}/provision`,
      `curl -fsSL --proto =https --tlsv1.2 --max-time 120 -o ${COMPOSER_SETUP} https://getcomposer.org/installer`,
      `curl -fsSL --proto =https --tlsv1.2 --max-time 120 -o ${COMPOSER_SIG} https://composer.github.io/installer.sig`,
      `php -r ${COMPOSER_VERIFY} -- ${COMPOSER_SETUP} ${COMPOSER_SIG}`,
      `php ${COMPOSER_SETUP} --quiet --install-dir=/usr/local/bin --filename=composer`,
      `rm -f -- ${COMPOSER_SETUP} ${COMPOSER_SIG}`,
    ]);
    expect(planned).toMatchObject({
      riskClass: 'provision',
      serverReaches: ['getcomposer.org', 'composer.github.io'],
    });
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
  });

  // Review of #318: the installer runs only after both downloads, and only after the check of the one it runs.
  it('refuses the installer out of order: unchecked, checked before a download, or downloaded again after', () => {
    for (const operations of [
      [SETUP, SIG, INSTALL], // never checked
      [SETUP, SIG, INSTALL, VERIFY], // checked after it ran
      [SETUP, VERIFY, SIG, INSTALL], // checked before the signature came
      [SIG, VERIFY, SETUP, INSTALL], // the installer downloaded after its check
      [SETUP, SIG, VERIFY, SETUP, INSTALL], // downloaded again after its check
      [INSTALL], // nothing downloaded
    ])
      expect(
        () => checkOperations(operations),
        JSON.stringify(operations.map((op) => op.kind === 'command' && op.argv[0])),
      ).toThrow('Composer');
    expect(() => checkOperations([SETUP, SIG, VERIFY, INSTALL])).not.toThrow();
    // Downloading and checking without running the installer changes nothing that matters.
    expect(() => checkOperations([SETUP, SIG, VERIFY])).not.toThrow();
  });
});

describe('the composer module', () => {
  it('is done once /usr/local/bin/composer answers its version', () => {
    const check = (composer: string | null) =>
      PROVISION_MODULE_CHECKS.composer!.check({
        server,
        probe,
        profile,
        facts: facts({ composer }),
        live: new Map(),
      });
    expect(check(null)).toMatchObject({
      done: false,
      found: 'No Composer',
      requests: [{ area: 'provision', step: 'composer' }],
    });
    expect(check('2.8.4')).toMatchObject({ done: true, found: 'Composer 2.8.4' });
  });
});

/** A `php` that runs here, or null (the check runs on the Server's PHP; here only when one is installed). */
function localPhp(): string | null {
  const run = spawnSync('php', ['-r', 'echo "ok";'], { encoding: 'utf8', timeout: 10_000 });
  return run.status === 0 && run.stdout === 'ok' ? 'php' : null;
}
const php = localPhp();

describe.skipIf(php === null)('COMPOSER_VERIFY, with this machine’s php', () => {
  const verify = (installer: string, signature: string): number | null => {
    const dir = mkdtempSync(path.join(tmpdir(), 'composer-verify-'));
    dirs.push(dir);
    writeFileSync(path.join(dir, 'setup.php'), installer);
    writeFileSync(path.join(dir, 'installer.sig'), signature);
    return spawnSync(php!, [
      '-r',
      COMPOSER_VERIFY,
      '--',
      path.join(dir, 'setup.php'),
      path.join(dir, 'installer.sig'),
    ]).status;
  };
  const installer = '<?php echo "installer";\n';
  const sha384 = createHash('sha384').update(installer).digest('hex');

  it('passes the installer whose SHA-384 is the signature, and nothing else', () => {
    expect(verify(installer, `${sha384}\n`)).toBe(0);
    expect(verify(`${installer}// tampered\n`, sha384)).toBe(1);
    expect(verify(installer, '')).toBe(1);
    expect(verify(installer, 'not a signature')).toBe(1);
  });
});
