import {
  APT_PACKAGE_PATTERN,
  MONITOR_PLANNED_PACKAGES_MAX,
  RPM_PACKAGE_PATTERN,
  suiteError,
  type ServerChangeRequest,
  type ServerChangeWarning,
} from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import { nevra, packageManagerOf } from '#core/servers/dnf';
import { namedList } from '#core/util/names';
import type { AreaModule, PlannedOperation } from '../area';
import { DNF_PINS_PER_COMMAND, DNF_UPGRADE_ARGV, PINS_PER_COMMAND, UPGRADE_ARGV } from '../script';
import { unsafeValue } from '../templates';
import { readDnfUpdates } from './updates-dnf';
import { readUpdates, type UpdatesRead } from './upkeep-read';

// Security updates, and others (monitor applet design §4.9, MON-32; WP 16.18), planned from apt's own simulation: the
// plan refreshes apt's lists, picks the packages, and simulates installing them as the job will (upkeep-read.ts). Each
// package the simulation installs, new dependencies too, becomes a pin, `<name>=<version>`, so what installs is what
// was approved, and a hand-edited config file is kept; the job simulates the same again before it installs and stops
// on any difference (apply.sh's job_upgrade_check). A simulation that removes a package refuses `updatesWouldRemove`,
// and one that installs nothing `noUpdates`. A revert can't uninstall (`packagesStay`). Risk class `provision`.
// On the RHEL family (server observability, item 6) dnf plans them instead: each update `check-update` offers is pinned
// to its NEVRA, and the job checks that dnf still offers each before it installs (apply.sh's job_dnf_check). dnf runs
// without --allowerasing, so it removes nothing; config files a package changes are kept, as rpm keeps them.

type UpdatesRequest = Extract<ServerChangeRequest, { area: 'updates' }>;

/** A kernel or the C library: the server runs the old one until it reboots. */
const NEEDS_REBOOT = /^(?:linux-image-.+|libc6|kernel(?:-core)?|glibc)$/;
/** At most this many names in a refusal. */
const NAMED_MAX = 5;

export const updates: AreaModule<UpdatesRequest, UpdatesRead> = {
  reads(request) {
    // The contract checked them; checked again before any goes into a script, and against the Server's own package
    // manager once inspect knows it.
    if (Array.isArray(request.packages) && !request.packages.every((name) => RPM_PACKAGE_PATTERN.test(name)))
      throw unsafeValue('packages');
    return { paths: [], appUser: false, serves: true };
  },

  async inspect({ request, session, server, probe, privilege, signal }) {
    const dnf = packageManagerOf(probe.os) === 'dnf';
    if (
      !dnf &&
      Array.isArray(request.packages) &&
      !request.packages.every((name) => APT_PACKAGE_PATTERN.test(name))
    )
      throw unsafeValue('packages');
    return (dnf ? readDnfUpdates : readUpdates)(session, server, privilege, request.packages, signal);
  },

  plan({ request, server, probe, inspected }) {
    if (inspected === undefined) throw new Error('An updates change set is planned from what inspect read');
    const { packages, removes } = inspected;
    if (removes.length > 0)
      throw refusal(
        'INVALID_INPUT',
        'updatesWouldRemove',
        `Installing these updates on ${server.name} would remove ${namedList(removes, NAMED_MAX)}`,
        'Choose packages that remove nothing, or install these on the server by hand.',
      );
    if (packages.length === 0)
      throw refusal(
        'INVALID_INPUT',
        'noUpdates',
        Array.isArray(request.packages)
          ? `None of these packages has an update on ${server.name}`
          : `${server.name} has no ${request.packages === 'security' ? 'security ' : ''}updates to install`,
      );
    if (packages.length > MONITOR_PLANNED_PACKAGES_MAX)
      throw suiteError(
        'INVALID_INPUT',
        `${server.name} has ${packages.length} updates: more than one plan installs (${MONITOR_PLANNED_PACKAGES_MAX})`,
        { hint: 'Plan them by package, a few hundred at a time.' },
      );
    const dnf = packageManagerOf(probe.os) === 'dnf';
    const pins = packages.map((pkg) =>
      dnf ? nevra({ name: pkg.name, arch: pkg.arch ?? '', evr: pkg.to }) : `${pkg.name}=${pkg.to}`,
    );
    const [argv, perCommand] = dnf
      ? [DNF_UPGRADE_ARGV, DNF_PINS_PER_COMMAND]
      : [UPGRADE_ARGV, PINS_PER_COMMAND];
    const operations: PlannedOperation[] = [];
    for (let at = 0; at < pins.length; at += perCommand)
      operations.push({
        kind: 'command',
        argv: [...argv, ...pins.slice(at, at + perCommand)],
        why: 'install',
      });
    const warnings: ServerChangeWarning[] = ['packagesStay'];
    if (packages.some((pkg) => NEEDS_REBOOT.test(pkg.name))) warnings.push('rebootAfter');
    return {
      riskClass: 'provision',
      operations,
      warnings,
      serverReaches: inspected.hosts,
      detail: { area: 'updates', packages, refreshedAt: inspected.refreshedAt },
    };
  },
};
