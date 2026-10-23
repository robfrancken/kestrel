import type { ServerChangeRequest } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import type { AreaModule } from '../area';
import { checked, isManagedPath } from '../templates';

// PHP versions on a Server (deploy Phase 2 plan §3.4, D10): PHP-FPM and the Laravel extensions, side by side, from
// the ondrej/php PPA on Ubuntu (Debian's own archive on Debian, where a PPA doesn't apply), started and enabled; a
// version removed only while no managed pool uses it (`phpInUse`); and the CLI default through update-alternatives.
// A revert never uninstalls (`packagesStay`).

type PhpRequest = Extract<ServerChangeRequest, { area: 'php' }>;

const PHP_VERSION = /^\d{1,2}\.\d{1,2}$/;
const EXTENSIONS = [
  'cli',
  'mbstring',
  'xml',
  'curl',
  'zip',
  'mysql',
  'pgsql',
  'sqlite3',
  'bcmath',
  'intl',
  'gd',
  'redis',
] as const;

const packagesOf = (version: string): string[] => [
  `php${version}-fpm`,
  ...EXTENSIONS.map((extension) => `php${version}-${extension}`),
];

export const php: AreaModule<PhpRequest> = {
  reads(request) {
    checked('version', request.version, PHP_VERSION);
    // Removing reads every managed file: a pool of that version, whichever Project's, keeps it installed.
    return request.action === 'remove'
      ? { paths: [], appUser: false, managed: true }
      : { paths: [], appUser: false };
  },

  plan({ request, server, probe, live }) {
    const version = checked('version', request.version, PHP_VERSION);
    switch (request.action) {
      case 'install': {
        const ubuntu = probe.os?.id === 'ubuntu';
        return {
          riskClass: 'provision',
          operations: [
            {
              kind: 'packages',
              install: packagesOf(version),
              remove: [],
              sources: ubuntu ? ['ppa:ondrej/php'] : [],
            },
            { kind: 'command', argv: ['systemctl', 'enable', '--now', `php${version}-fpm`], why: 'enable' },
          ],
          warnings: ['packagesStay'],
          // add-apt-repository asks Launchpad's API for the PPA's signing key.
          serverReaches: ubuntu
            ? ['ppa.launchpadcontent.net', 'api.launchpad.net', 'archive.ubuntu.com']
            : ['deb.debian.org'],
        };
      }
      case 'remove': {
        const pools = `/etc/php/${version}/fpm/pool.d/`;
        if (
          [...live].some(
            ([path, file]) => file.kind !== 'absent' && path.startsWith(pools) && isManagedPath(path),
          )
        )
          throw refusal(
            'INVALID_INPUT',
            'phpInUse',
            `A site on ${server.name} still uses PHP ${version}`,
            'Remove that site, or move it to another PHP version, first.',
          );
        return {
          riskClass: 'destructive',
          operations: [{ kind: 'packages', install: [], remove: packagesOf(version), sources: [] }],
        };
      }
      case 'cliDefault':
        if (!probe.php.some((p) => p.version === version))
          throw refusal(
            'INVALID_INPUT',
            'toolMissing',
            `PHP ${version} isn’t installed on ${server.name}`,
            `Install PHP ${version} on the Server page first.`,
          );
        return {
          riskClass: 'write',
          operations: [
            {
              kind: 'command',
              argv: ['update-alternatives', '--set', 'php', `/usr/bin/php${version}`],
              why: 'other',
            },
          ],
        };
    }
  },
};
