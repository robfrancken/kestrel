import {
  COMPOSER_SETUP,
  COMPOSER_SIG,
  COMPOSER_STAGING,
  COMPOSER_VERIFY,
} from '#core/applets/deploy/changes/script';
import { command } from '#core/applets/deploy/changes/templates';
import type { ProvisionModule, ProvisionStep } from './module';

// Composer (deploy Phase 3 plan §1.2 item 9, §3.4, Q4; review focus 6): the official installer from getcomposer.org
// and its signature from composer.github.io, each into root's 0700 staging folder, never a home. Composer's own check
// (`php -r COMPOSER_VERIFY`) compares the installer's SHA-384 with the signature and exits 1 otherwise, so a hostile or
// truncated installer never runs; the engine refuses the installer in any other order (review of #318). The staging
// files go after. Ubuntu's `composer` package isn't used: its dependencies pull the PPA's newest PHP.

/** curl's options for each download: https only, TLS 1.2 and up, failing on an HTTP error, within two minutes. */
const curl = (to: string, url: string) =>
  command('install', 'curl', '-fsSL', '--proto', '=https', '--tlsv1.2', '--max-time', '120', '-o', to, url);

export const composer: ProvisionModule = {
  check({ facts }) {
    return {
      found: facts.composer === null ? 'No Composer' : `Composer ${facts.composer}`,
      done: facts.composer !== null,
      requests: [{ area: 'provision', step: 'composer' }],
    };
  },
};

export const composerStep: ProvisionStep<'composer'> = {
  paths: () => [],
  plan: () => ({
    riskClass: 'provision',
    operations: [
      command('other', 'install', '-d', '-m', '0700', '--', COMPOSER_STAGING),
      curl(COMPOSER_SETUP, 'https://getcomposer.org/installer'),
      curl(COMPOSER_SIG, 'https://composer.github.io/installer.sig'),
      command('other', 'php', '-r', COMPOSER_VERIFY, '--', COMPOSER_SETUP, COMPOSER_SIG),
      command(
        'install',
        'php',
        COMPOSER_SETUP,
        '--quiet',
        '--install-dir=/usr/local/bin',
        '--filename=composer',
      ),
      command('other', 'rm', '-f', '--', COMPOSER_SETUP, COMPOSER_SIG),
    ],
    serverReaches: ['getcomposer.org', 'composer.github.io'],
  }),
};
