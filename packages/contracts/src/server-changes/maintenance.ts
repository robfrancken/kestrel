import { z } from 'zod';

import { RPM_PACKAGE_PATTERN } from './operations';

// Monitor applet design §4.9, MON-32–MON-34 (2.61.0; WP 16.18 builds them in {applet.deploy}'s engine): the change-set
// areas a server's upkeep goes through. {applet.monitor} plans them through the core's server-changes seam and never
// imports {applet.deploy}; each is planned, shown exactly, approved by its hash and run as one of the engine's jobs.
// Nothing here runs on its own.
//
// - `updates`: the packages to upgrade, by name, or every pending security update, or every update. The plan pins
//   each to the exact version a simulation found (`<name>=<version>`), keeps a hand-edited config file, and refuses
//   one that would remove a package; the job simulates again before installing and stops on a different list.
//   2.70.0: on the RHEL family, dnf: each pinned to its NEVRA from `dnf check-update`, checked again the same way.
//   Risk class `provision`.
// - `reboot`: `shutdown -r +1`, so it can still be cancelled for a minute. Risk class `provision`.
// - `restart`: `systemctl restart` for each unit, each one the server lists. Risk class `execute`.

export const UPDATES_PACKAGES_MAX = 500;
export const RESTART_UNITS_MAX = 50;

/** Which updates to install: every pending security update, every pending update, or these packages. */
export type UpdatesSelection = 'security' | 'all' | string[];

/** A unit `restart` takes: a service by its systemd name, never starting with `-` (it can't read as an option). */
export const RESTART_UNIT_PATTERN = /^[A-Za-z0-9:_.\\@][A-Za-z0-9:_.\\@-]{0,239}\.service$/;

export type ServerMaintenanceRequest =
  { area: 'updates'; packages: UpdatesSelection } | { area: 'reboot' } | { area: 'restart'; units: string[] };

const unique = (values: readonly string[]) => new Set(values).size === values.length;

export const UpdatesSelectionSchema = z.union([
  z.enum(['security', 'all']),
  // By name as apt or dnf takes it (2.70.0); the core checks each against its Server's own package manager.
  z
    .array(z.string().regex(RPM_PACKAGE_PATTERN))
    .min(1)
    .max(UPDATES_PACKAGES_MAX)
    .refine(unique, 'Each package once'),
]);

export const RestartUnitsSchema = z
  .array(z.string().regex(RESTART_UNIT_PATTERN))
  .min(1)
  .max(RESTART_UNITS_MAX)
  .refine(unique, 'Each unit once');

export const UpdatesChangeRequestSchema = z.strictObject({
  area: z.literal('updates'),
  packages: UpdatesSelectionSchema,
});
export const RebootChangeRequestSchema = z.strictObject({ area: z.literal('reboot') });
export const RestartChangeRequestSchema = z.strictObject({
  area: z.literal('restart'),
  units: RestartUnitsSchema,
});
