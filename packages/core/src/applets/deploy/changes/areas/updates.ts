import {
  APT_PACKAGE_PATTERN,
  MONITOR_PLANNED_PACKAGES_MAX,
  suiteError,
  type ServerChangeRequest,
  type ServerChangeWarning,
} from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import { namedList } from '#core/util/names';
import type { AreaModule, PlannedOperation } from '../area';
import { PINS_PER_COMMAND, UPGRADE_ARGV } from '../script';
import { unsafeValue } from '../templates';
import { readUpdates, type UpdatesRead } from './upkeep-read';

// Security updates, and others (monitor applet design §4.9, MON-32; WP 16.18), planned from apt's own simulation: the
// plan refreshes apt's lists, picks the packages, and simulates installing them as the job will (upkeep-read.ts). Each
// package the simulation installs, new dependencies too, becomes a pin, `<name>=<version>`, so what installs is what
// was approved, and a hand-edited config file is kept; the job simulates the same again before it installs and stops
// on any difference (apply.sh's job_upgrade_check). A simulation that removes a package refuses `updatesWouldRemove`,
// and one that installs nothing `noUpdates`. A revert can't uninstall (`packagesStay`). Risk class `provision`.

type UpdatesRequest = Extract<ServerChangeRequest, { area: 'updates' }>;

/** A kernel or the C library: the server runs the old one until it reboots. */
const NEEDS_REBOOT = /^(?:linux-image-.+|libc6)$/;
/** At most this many names in a refusal. */
const NAMED_MAX = 5;

export const updates: AreaModule<UpdatesRequest, UpdatesRead> = {
  reads(request) {
    // The contract checked them; checked again before any goes into a script.
    if (Array.isArray(request.packages) && !request.packages.every((name) => APT_PACKAGE_PATTERN.test(name)))
      throw unsafeValue('packages');
    return { paths: [], appUser: false, serves: true };
  },

  inspect: ({ request, session, server, privilege, signal }) =>
    readUpdates(session, server, privilege, request.packages, signal),

  plan({ request, server, inspected }) {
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
    const pins = packages.map((pkg) => `${pkg.name}=${pkg.to}`);
    const operations: PlannedOperation[] = [];
    for (let at = 0; at < pins.length; at += PINS_PER_COMMAND)
      operations.push({
        kind: 'command',
        argv: [...UPGRADE_ARGV, ...pins.slice(at, at + PINS_PER_COMMAND)],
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
