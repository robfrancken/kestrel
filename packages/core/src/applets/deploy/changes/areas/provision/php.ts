import type { ServerChangeRequest, ServerPhp } from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import type { ProvisionModule } from './module';

// PHP (deploy Phase 3 plan §3.4, D10, Q8): Phase 2's own `php install` for each version the profile names that isn't
// there with its FPM running, then `php cliDefault` when the CLI isn't the profile's. Versions the profile doesn't name
// stay: provisioning only adds. Phase 2 installs from the ondrej PPA on Ubuntu, which builds for 24.04 only: on 26.04
// the PPA points to packages.sury.org, so a version that isn't installed already is `phpUnavailable`, naming the
// release. PR 9's VM run checks the table again.

/**
 * The PHP versions the ondrej PPA publishes for each Ubuntu release provisioning supports (Launchpad, 2026-10-27):
 * 5.6, 7.0–7.4 and 8.0–8.6 for noble; none for resolute.
 */
const PPA_BUILDS: Readonly<Record<string, ReadonlySet<string>>> = {
  '24.04': new Set([
    '5.6',
    '7.0',
    '7.1',
    '7.2',
    '7.3',
    '7.4',
    '8.0',
    '8.1',
    '8.2',
    '8.3',
    '8.4',
    '8.5',
    '8.6',
  ]),
  '26.04': new Set(),
};

export const php: ProvisionModule = {
  check({ profile, probe, server }) {
    const running = (version: string) => probe.php.some((p) => p.version === version && p.fpm === 'active');
    const missing = profile.php.filter((version) => !running(version));
    const release = probe.os?.version ?? '';
    // Phase 2's install adds the PPA first, whatever is there: for a release it doesn't build for, that source would
    // break apt on every later run. So a version short of a running FPM, the CLI alone or a stopped FPM included, is
    // refused rather than installed (review of #343).
    const unavailable = missing.filter((version) => !PPA_BUILDS[release]?.has(version));
    if (unavailable.length > 0)
      throw refusal(
        'INVALID_INPUT',
        'phpUnavailable',
        `The ondrej PPA has no build of PHP ${unavailable.join(', ')} for ${probe.os?.pretty ?? `Ubuntu ${release}`} on ${server.name}`,
        `Install or start ${unavailable.map((version) => `php${version}-fpm`).join(' and ')} by hand (the release's archive or packages.sury.org), or choose a version the PPA builds, then plan again.`,
      );
    const cli = probe.php.find((p) => p.cliDefault)?.version ?? null;
    const requests: ServerChangeRequest[] = [
      ...missing.map((version): ServerChangeRequest => ({ area: 'php', version, action: 'install' })),
      ...(cli === profile.cliDefault
        ? []
        : [{ area: 'php', version: profile.cliDefault, action: 'cliDefault' } as const]),
    ];
    // Phase 2's CLI default refuses a version that isn't installed: plan it as the Server will be by then.
    const after: ServerPhp[] = [
      ...probe.php.filter((p) => !missing.includes(p.version)),
      ...missing.map((version): ServerPhp => ({ version, fpm: 'active', cliDefault: false })),
    ];
    return {
      found: probe.php.length === 0 ? 'No PHP' : `PHP ${probe.php.map((p) => p.version).join(', ')}`,
      done: requests.length === 0,
      requests,
      ...(missing.length === 0 ? {} : { probe: { ...probe, php: after } }),
    };
  },
};
